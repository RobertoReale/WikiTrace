// Version 1's data (src/import/v1.ts): an invented v1 export, its older bare-array form and v1's
// storage, imported into fake-indexeddb.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { identifyPage } from '../../src/core/keys';
import type { Visit } from '../../src/core/types';
import { displayedVisits } from '../../src/core/visits';
import { openArchive, read, STORE_NAMES, write, type ArchiveDb } from '../../src/db/index';
import { mergePages, recordVisits, removePage } from '../../src/db/record';
import { CUSTOM_SITES_META, loadCustomSites } from '../../src/db/sites';
import { countBySite } from '../../src/ui/counts';
import {
  migrateV1,
  parseV1,
  readV1,
  runV1,
  scanV1File,
  topicOfCategory,
  V1_MIGRATION_META,
  V1Error,
  v1Scan,
  type V1Report,
  type V1Storage,
} from '../../src/import/v1';

let counter = 0;
const open: ArchiveDb[] = [];

async function fresh(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `v1-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

const T0 = Date.UTC(2024, 4, 10, 8, 0, 0);
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const ENTROPIA_MOBILE = 'https://it.m.wikipedia.org/wiki/Entropia';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';
const HEAT = 'https://en.wikipedia.org/wiki/Heat';
const ROMA_EN = 'https://en.wikipedia.org/wiki/Roma';
const TERMODINAMICA = 'https://it.wikipedia.org/wiki/Termodinamica';
const PANE = 'https://example.org/ricette/pane';
const POST = 'https://blog.example.org/post';
const ELSEWHERE = 'https://www.example.net/articolo-da-leggere';

function key(url: string): string {
  const identity = identifyPage(url, [{ host: 'example.org' }]);
  if (!identity) throw new Error(`no key for ${url}`);
  return identity.key;
}

/** A page record as v1 stored and exported it. */
function v1Page(id: string, url: string, time: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    url,
    title: decodeURIComponent(url.split('/').pop() ?? '').replace(/_/g, ' '),
    timestamp: time,
    parentId: null,
    categories: ['Termodinamica'],
    primaryCategory: 'Termodinamica',
    userCategory: null,
    visitCount: 1,
    ...extra,
  };
}

/** What v1's Export button writes: pages, reading list, tracked sites and their pages. */
function v1Export() {
  return {
    pages: [
      v1Page('p1', ENTROPIA, T0, { userCategory: 'Fisica', visitCount: 5 }),
      v1Page('p2', CALORE, T0 + MINUTE, { parentId: 'p1', userCategory: 'Letture estive', visitCount: 2 }),
      v1Page('p3', HEAT, T0 + 2 * MINUTE, { parentId: 'p2' }),
      // The same page under another address: two v1 records, one page in the archive.
      v1Page('p4', ENTROPIA_MOBILE, T0 + DAY, { visitCount: 3 }),
      // v1 merged it:Roma and en:Roma by slug; the record's URL says which one it is.
      v1Page('p5', ROMA_EN, T0 + 2 * DAY, { title: 'Roma', visitCount: 4 }),
      // Unreadable: no address, and no time.
      { id: 'p6', title: 'Senza indirizzo', timestamp: T0 },
      { id: 'p7', url: TERMODINAMICA, title: 'Termodinamica' },
    ],
    readingList: [
      { id: 'r1', url: TERMODINAMICA, title: 'Termodinamica', userCategory: 'Da leggere', savedAt: T0 + 3 * DAY },
      { id: 'r2', url: ELSEWHERE, title: 'Un articolo altrove', userCategory: 'General', savedAt: T0 + 4 * DAY },
    ],
    trackedSites: [{ domain: 'example.org', name: 'Ricette' }],
    customSites: {
      'example.org': {
        name: 'Ricette',
        pages: [
          { id: 'c1', url: PANE, title: 'Pane fatto in casa', timestamp: T0 + 5 * DAY, parentId: null, categories: [], primaryCategory: null, visitCount: 6 },
          { id: 'c2', url: POST, title: 'Un post', timestamp: T0 + 5 * DAY + MINUTE, parentId: 'c1', categories: [], primaryCategory: null, visitCount: 1 },
        ],
      },
    },
  };
}

/** The same data as v1 kept it in `chrome.storage.local`: records by id. */
function v1Storage(): Record<string, unknown> {
  const data = v1Export();
  const byId = (items: Record<string, unknown>[]) => Object.fromEntries(items.map((item, i) => [typeof item['id'] === 'string' ? item['id'] : `x${String(i)}`, item]));
  return {
    pages: byId(data.pages),
    readingList: byId(data.readingList),
    trackedSites: data.trackedSites,
    'csite_example.org': byId(data.customSites['example.org'].pages),
    settings: { saveMode: 'auto', revisitNotify: true },
    graphPositions: { p1: { x: 1, y: 2 } },
  };
}

function fakeStorage(items: Record<string, unknown>): V1Storage & { reads: string[][] } {
  const reads: string[][] = [];
  return {
    reads,
    get(keys: string[]) {
      reads.push(keys);
      return Promise.resolve(Object.fromEntries(keys.filter((name) => Object.hasOwn(items, name)).map((name) => [name, structuredClone(items[name])])));
    },
  };
}

function fileOf(value: unknown): Blob {
  return new Blob([typeof value === 'string' ? value : JSON.stringify(value, null, 2)], { type: 'application/json' });
}

async function importFile(db: ArchiveDb, value: unknown, sites?: string[]): Promise<V1Report> {
  const scanned = await scanV1File(fileOf(value), db);
  return runV1(db, scanned, { sites: sites ?? scanned.sites.map((site) => site.site) });
}

async function visits(db: ArchiveDb): Promise<Visit[]> {
  return read(db, ['visits'], (tx) => tx.objectStore('visits').index('time').getAll());
}

/** Every record of every store, visits without their ids. */
async function dump(db: ArchiveDb) {
  return read(db, STORE_NAMES, async (tx) => {
    const all = await Promise.all(STORE_NAMES.map((name) => tx.objectStore(name).getAll()));
    const records = Object.fromEntries(STORE_NAMES.map((name, i) => [name, all[i]])) as Record<string, unknown[]>;
    for (const visit of records['visits'] as Visit[]) delete visit.id;
    return records;
  });
}

describe('v1 export', () => {
  it('brings in pages, origins, overrides, reading list, custom sites and counts', async () => {
    const db = await fresh();
    const report = await importFile(db, v1Export());

    // Pages and origins: one visit per record, from the page its parentId names.
    expect((await visits(db)).map((v) => [v.page, v.time, v.from, v.how, v.source])).toEqual([
      [key(ENTROPIA), T0, undefined, 'other', 'v1'],
      [key(CALORE), T0 + MINUTE, key(ENTROPIA), 'link', 'v1'],
      [key(HEAT), T0 + 2 * MINUTE, key(CALORE), 'link', 'v1'],
      [key(ENTROPIA), T0 + DAY, undefined, 'other', 'v1'],
      [key(ROMA_EN), T0 + 2 * DAY, undefined, 'other', 'v1'],
      [key(PANE), T0 + 5 * DAY, undefined, 'other', 'v1'],
      [key(POST), T0 + 5 * DAY + MINUTE, key(PANE), 'link', 'v1'],
    ]);
    expect(report).toMatchObject({ added: 7, known: 0, skipped: 0, invalid: 0, cancelled: false });

    const pages = await read(db, ['pages'], (tx) => tx.objectStore('pages').getAll());
    const page = (url: string) => pages.find((p) => p.key === key(url));
    expect(page(CALORE)?.title).toBe('Calore');
    expect(page(POST)?.site).toBe('custom');

    // Counts: v1's count is kept, summed over its records of one page, and wins over fewer visits.
    expect(page(ENTROPIA)).toMatchObject({ visitCount: 2, v1Visits: 8 });
    expect(page(CALORE)).toMatchObject({ visitCount: 1, v1Visits: 2 });
    expect(page(PANE)).toMatchObject({ visitCount: 1, v1Visits: 6 });
    expect(displayedVisits(page(ENTROPIA) ?? { visitCount: 0 })).toBe(8);
    expect((await countBySite(db)).map((c) => [c.site, c.pages, c.visits])).toEqual([
      ['wikipedia', 4, 8 + 2 + 1 + 4],
      ['custom', 2, 6 + 1],
    ]);

    // Overrides: a category that names a topic becomes it; any other text is kept as it is.
    const overrides = await read(db, ['overrides'], (tx) => tx.objectStore('overrides').getAll());
    expect(overrides).toEqual([
      { key: key(CALORE), category: 'Letture estive' },
      { key: key(ENTROPIA), topic: 'science' },
    ]);

    // Reading list: by page key; a page of no tracked site by its address.
    const reading = await read(db, ['reading'], (tx) => tx.objectStore('reading').getAll());
    expect(reading).toEqual([
      { key: ELSEWHERE, url: ELSEWHERE, title: 'Un articolo altrove', category: 'General', savedAt: T0 + 4 * DAY },
      { key: key(TERMODINAMICA), url: TERMODINAMICA, title: 'Termodinamica', category: 'Da leggere', savedAt: T0 + 3 * DAY },
    ]);

    // Custom sites: in the registry.
    expect(await loadCustomSites(db)).toEqual([{ host: 'example.org' }]);
    expect(report).toMatchObject({ overrides: 2, reading: 2, sites: 1, counts: 6 });
  });

  it('takes the URL as the truth for a page v1 merged across languages', async () => {
    const db = await fresh();
    await importFile(db, v1Export());
    const pages = await read(db, ['pages'], (tx) => tx.objectStore('pages').getAllKeys());
    expect(pages).toContain('wiki:en:Roma');
    expect(pages).not.toContain('wiki:it:Roma');
  });

  it('says what it could not read, in the preview', async () => {
    const db = await fresh();
    const data = v1Export();
    data.pages.push(v1Page('p8', 'https://www.example.com/fuori', T0));
    const scanned = await scanV1File(fileOf(data), db);
    // Two records without address or time, one page on no site v2 knows.
    expect(scanned.v1.unreadable).toBe(3);
    expect(scanned.v1.form).toBe('export');
    expect(scanned.sites.map((site) => [site.site, site.pages, site.visits, site.added])).toEqual([
      ['wikipedia', 4, 5, 5],
      ['example.org', 2, 2, 2],
    ]);
  });

  it('reads the older export, a bare array of pages, with dates as text', async () => {
    const db = await fresh();
    const older = [
      { id: 'a', url: ENTROPIA, title: 'Entropia', date: new Date(T0).toISOString(), parentId: null },
      { id: 'b', url: CALORE, title: 'Calore', date: new Date(T0 + MINUTE).toISOString(), parentId: 'a', userCategory: 'Storia' },
    ];
    const scanned = await scanV1File(fileOf(older), db);
    expect(scanned.v1.form).toBe('array');
    await runV1(db, scanned, { sites: ['wikipedia'] });
    expect((await visits(db)).map((v) => [v.page, v.time, v.from])).toEqual([
      [key(ENTROPIA), T0, undefined],
      [key(CALORE), T0 + MINUTE, key(ENTROPIA)],
    ]);
    expect(await read(db, ['overrides'], (tx) => tx.objectStore('overrides').getAll())).toEqual([{ key: key(CALORE), topic: 'history' }]);
  });

  it('importing twice is the same as once', async () => {
    const once = await fresh();
    await importFile(once, v1Export());
    const twice = await fresh();
    await importFile(twice, v1Export());
    const second = await importFile(twice, v1Export());
    expect(second).toMatchObject({ added: 0, known: 7, overrides: 0, reading: 0, sites: 0, counts: 0 });
    expect(await dump(twice)).toEqual(await dump(once));
  });

  it('a broken file changes nothing', async () => {
    const db = await fresh();
    await recordVisits(db, [{ url: TERMODINAMICA, time: T0, how: 'typed', source: 'live' }]);
    const before = await dump(db);
    const text = JSON.stringify(v1Export());
    const broken: unknown[] = [
      text.slice(0, Math.floor(text.length / 2)),
      '',
      '<!doctype html><title>WikiTrace</title>',
      { 'Browser History': [{ url: ENTROPIA, time_usec: T0 * 1000 }] },
      { settings: { theme: 'dark' } },
      [1, 2, 3],
      42,
      { ...v1Export(), pages: 'non è una lista' },
      { ...v1Export(), customSites: [PANE] },
    ];
    for (const value of broken) {
      await expect(importFile(db, value)).rejects.toBeInstanceOf(V1Error);
    }
    expect(await dump(db)).toEqual(before);
  });

  it('refuses a Takeout file with a message that says where it goes', () => {
    expect(() => parseV1(JSON.stringify({ 'Browser History': [] }))).toThrow(/Google Takeout/);
    expect(() => parseV1('{"pages": [')).toThrow(/could not be read as JSON/);
  });

  it('reads a file that starts with a byte-order mark', async () => {
    const db = await fresh();
    const bom = new Uint8Array([0xef, 0xbb, 0xbf]);
    const scanned = await scanV1File(new Blob([bom, JSON.stringify(v1Export())]), db);
    expect(scanned.visits).toHaveLength(7);
    expect(parseV1(String.fromCharCode(0xfeff) + JSON.stringify([v1Page('a', ENTROPIA, T0)])).pages).toHaveLength(1);
  });

  it("keeps the owner's override and reading-list entry already in the archive", async () => {
    const db = await fresh();
    await write(db, ['overrides', 'reading'], async (tx) => {
      await tx.objectStore('overrides').put({ key: key(ENTROPIA), topic: 'tech' });
      await tx.objectStore('reading').put({ key: key(TERMODINAMICA), url: TERMODINAMICA, title: 'Mia', category: 'Mia', savedAt: T0 });
    });
    const report = await importFile(db, v1Export());
    expect(await read(db, ['overrides'], (tx) => tx.objectStore('overrides').get(key(ENTROPIA)))).toEqual({ key: key(ENTROPIA), topic: 'tech' });
    expect((await read(db, ['reading'], (tx) => tx.objectStore('reading').get(key(TERMODINAMICA))))?.title).toBe('Mia');
    expect(report).toMatchObject({ overrides: 1, reading: 1 });
  });

  it('writes nothing of a site the owner left out, except the reading list', async () => {
    const db = await fresh();
    const report = await importFile(db, v1Export(), ['example.org']);
    const pages = await read(db, ['pages'], (tx) => tx.objectStore('pages').getAllKeys());
    expect(pages).toEqual([key(POST), key(PANE)].sort());
    expect(await read(db, ['overrides'], (tx) => tx.objectStore('overrides').count())).toBe(0);
    expect(report).toMatchObject({ reading: 2, sites: 1, counts: 2 });

    const other = await fresh();
    await importFile(other, v1Export(), ['wikipedia']);
    // A custom site the owner did not choose stays out of the registry.
    expect(await loadCustomSites(other)).toEqual([]);
  });

  it('gives no count to a page the owner removed, and adds counts when two pages merge', async () => {
    const db = await fresh();
    await recordVisits(db, [{ url: CALORE, time: T0 - DAY, how: 'typed', source: 'live' }]);
    await removePage(db, key(CALORE), T0 + DAY);
    await importFile(db, v1Export());
    expect(await read(db, ['pages'], (tx) => tx.objectStore('pages').get(key(CALORE)))).toBeUndefined();

    await mergePages(db, key(HEAT), key(ENTROPIA));
    const merged = await read(db, ['pages'], (tx) => tx.objectStore('pages').get(key(ENTROPIA)));
    expect(merged).toMatchObject({ visitCount: 3, v1Visits: 8 + 1 });
  });

  it('matches categories to topics only exactly', () => {
    expect(topicOfCategory(' Fisica ')).toBe('science');
    expect(topicOfCategory('History & war')).toBe('history');
    expect(topicOfCategory('SOCIETÀ')).toBe('society');
    expect(topicOfCategory('Fisica quantistica')).toBeUndefined();
    expect(topicOfCategory('General')).toBeUndefined();
  });
});

describe('v1 in place', () => {
  it("imports v1's storage once, and deletes nothing", async () => {
    const db = await fresh();
    const items = v1Storage();
    const storage = fakeStorage(items);
    const migration = await migrateV1(storage, db, () => T0 + 10 * DAY);
    expect(migration?.at).toBe(T0 + 10 * DAY);
    expect(migration?.report).toMatchObject({ added: 7, overrides: 2, reading: 2, sites: 1, counts: 6 });
    // The storage interface it is given can only read; and it reads each custom site's pages.
    expect(storage.reads).toEqual([['pages', 'readingList', 'trackedSites'], ['csite_example.org']]);
    expect(items).toEqual(v1Storage());

    // The same archive as the exported file gives.
    const fromFile = await fresh();
    await importFile(fromFile, v1Export());
    const migrated = await dump(db);
    migrated['meta'] = (migrated['meta'] ?? []).filter((record) => (record as { name: string }).name !== V1_MIGRATION_META);
    expect(migrated).toEqual(await dump(fromFile));

    // Once: a second start reads nothing and changes nothing.
    const after = await dump(db);
    const again = fakeStorage(items);
    expect(await migrateV1(again, db)).toBeNull();
    expect(again.reads).toEqual([]);
    expect(await dump(db)).toEqual(after);
  });

  it('does nothing, and remembers nothing, where there is no v1 data', async () => {
    const db = await fresh();
    expect(await migrateV1(fakeStorage({ settings: {} }), db)).toBeNull();
    expect(await read(db, ['meta'], (tx) => tx.objectStore('meta').get(V1_MIGRATION_META))).toBeUndefined();
    // v1's data found later, as when v2 first ran on a fresh profile and then over v1's: imported.
    expect(await migrateV1(fakeStorage(v1Storage()), db)).not.toBeNull();
  });

  it('runs again whole after a migration that failed', async () => {
    const db = await fresh();
    const failing: V1Storage = { get: () => Promise.reject(new Error('storage unavailable')) };
    await expect(migrateV1(failing, db)).rejects.toThrow('storage unavailable');
    expect(await read(db, ['meta'], (tx) => tx.objectStore('meta').get(V1_MIGRATION_META))).toBeUndefined();
    expect((await migrateV1(fakeStorage(v1Storage()), db))?.report.added).toBe(7);
  });

  it('reads damaged storage as far as it can instead of refusing it', async () => {
    const db = await fresh();
    const data = readV1({ pages: 'rotto', readingList: [{ url: TERMODINAMICA, savedAt: T0 }], trackedSites: 7 }, 'storage');
    expect(data).toMatchObject({ form: 'storage', pages: [], unreadable: 2 });
    const scanned = await v1Scan(db, data);
    expect(scanned.v1.reading.map((entry) => entry.key)).toEqual([key(TERMODINAMICA)]);
  });

  it('keeps registry entries it cannot read when adding a site', async () => {
    const db = await fresh();
    await write(db, ['meta'], (tx) => tx.objectStore('meta').put({ name: CUSTOM_SITES_META, value: [{ host: 'altro.it' }, { future: true }] }));
    await importFile(db, v1Export());
    const stored = await read(db, ['meta'], (tx) => tx.objectStore('meta').get(CUSTOM_SITES_META));
    expect(stored?.value).toEqual([{ host: 'altro.it' }, { future: true }, { host: 'example.org' }]);
  });
});
