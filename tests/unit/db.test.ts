// The archive's database on fake-indexeddb: every store, the indexes the queries need,
// migrations, a newer version opened beside an older one, and a full quota.

import 'fake-indexeddb/auto';
import type { IDBPDatabase } from 'idb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ArchiveClosedError,
  DB_VERSION,
  MIGRATIONS,
  MigrationError,
  QuotaError,
  STORE_NAMES,
  openArchive,
  read,
  toDbError,
  write,
  type ArchiveDb,
  type Migration,
} from '../../src/db/index';
import { onArchiveChange, type ArchiveChange } from '../../src/db/changes';
import type {
  Alias,
  Facts,
  Job,
  NamedValue,
  Override,
  Page,
  ReadingEntry,
  Removed,
  Visit,
} from '../../src/core/types';

let counter = 0;
const open: ArchiveDb[] = [];

/** A database of its own for each test, closed after it. */
async function fresh(migrations?: readonly Migration[], name = `test-${String(++counter)}`) {
  const db = await openArchive({ name, ...(migrations ? { migrations } : {}) });
  open.push(db);
  return { db, name };
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
  vi.restoreAllMocks();
});

function page(key: string, site: Page['site'], lastVisit: number): Page {
  return {
    key,
    site,
    kind: 'article',
    url: `https://example.org/${key}`,
    title: key,
    lang: 'it',
    firstVisit: lastVisit - 1000,
    lastVisit,
    visitCount: 2,
  };
}

const ROMA = page('wiki:it:Roma', 'wikipedia', 300);
const ROMA_VISIT: Visit = { page: 'wiki:it:Roma', time: 300, how: 'link', source: 'live', from: 'wiki:en:Rome' };

const PAGES: Page[] = [
  ROMA,
  page('wiki:en:Rome', 'wikipedia', 100),
  page('treccani:enciclopedia/roma', 'treccani', 200),
  page('ilpost:2023/12/27/roma', 'ilpost', 400),
];

const VISITS: Visit[] = [
  ROMA_VISIT,
  { page: 'wiki:it:Roma', time: 50, how: 'typed', source: 'history' },
  { page: 'wiki:en:Rome', time: 100, how: 'newtab', source: 'takeout' },
  { page: 'treccani:enciclopedia/roma', time: 200, how: 'other', source: 'v1' },
];

const FACTS: Facts = {
  key: 'wiki:it:Roma',
  qid: 'Q900000001',
  description: 'capitale',
  rawTopics: { 'Geography.Regions.Europe': 0.9 },
  categories: ['Città'],
  tags: ['Lazio'],
  concepts: ['Q900000002'],
  // The largest 53-bit value must come back exact, and as a Float64Array.
  linkHashes: new Float64Array([2 ** 53 - 1, 12345]),
  titleHashes: new Float64Array([987654321]),
  status: 'done',
  fetchedAt: 500,
  version: 1,
};

const lane = { host: 'it.wikipedia.org', lastVisit: 300, version: 0 };
const JOBS: Job[] = [
  { key: 'wiki:it:Roma', step: 'wiki-meta', state: 'waiting', attempts: 0, notBefore: 30, ...lane },
  { key: 'wiki:it:Roma', step: 'wiki-links', state: 'waiting', attempts: 1, notBefore: 10, ...lane, lastVisit: 299 },
  { key: 'wiki:en:Rome', step: 'wiki-meta', state: 'waiting', attempts: 0, notBefore: 99, ...lane, host: 'en.wikipedia.org', lastVisit: 100 },
  { key: 'wiki:en:Rome', step: 'concept', state: 'failed', attempts: 5, notBefore: 1, ...lane, host: 'it.wikipedia.org', lastVisit: 100, doneAt: 1, error: 'HTTP 500' },
];

const ALIAS: Alias = { alias: 'wiki:it:Urbe', key: 'wiki:it:Roma' };
const OVERRIDE: Override = { key: 'wiki:it:Roma', topic: 'places' };
const REMOVED: Removed = { key: 'wiki:en:Rome', at: 700 };
const READING: ReadingEntry = { key: 'wiki:it:Roma', title: 'Roma', url: 'https://it.wikipedia.org/wiki/Roma', category: 'Viaggi', savedAt: 600 };
const DERIVED: NamedValue = { name: 'positions', value: new Float32Array([1, 2, 3]) };
const SETTING: NamedValue = { name: 'settings', value: { sites: ['example.org'] } };

/** Fills every store, as an archive in use would be. */
async function seed(db: ArchiveDb): Promise<void> {
  await write(db, STORE_NAMES, async (tx) => {
    for (const p of PAGES) await tx.objectStore('pages').put(p);
    for (const v of VISITS) await tx.objectStore('visits').add({ ...v });
    await tx.objectStore('aliases').put(ALIAS);
    await tx.objectStore('facts').put(FACTS);
    for (const j of JOBS) await tx.objectStore('jobs').put(j);
    await tx.objectStore('overrides').put(OVERRIDE);
    await tx.objectStore('removed').put(REMOVED);
    await tx.objectStore('reading').put(READING);
    await tx.objectStore('derived').put(DERIVED);
    await tx.objectStore('meta').put(SETTING);
  });
}

/** Every record of every store, for comparing two states of one archive. */
async function dump(db: ArchiveDb): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  for (const name of STORE_NAMES) out[name] = await db.getAll(name);
  return out;
}

describe('the schema', () => {
  it('creates every store of the data model, at the last version', async () => {
    const { db } = await fresh();
    expect(db.version).toBe(DB_VERSION);
    expect([...db.objectStoreNames].sort()).toEqual([...STORE_NAMES].sort());
    expect(await db.get('meta', 'schemaVersion')).toEqual({ name: 'schemaVersion', value: DB_VERSION });
  });

  it('creates the indexes the queries need, with one page visited once per millisecond', async () => {
    const { db } = await fresh();
    const tx = db.transaction(['pages', 'visits', 'jobs']);
    expect([...tx.objectStore('pages').indexNames].sort()).toEqual(['lastVisit', 'site-lastVisit']);
    expect([...tx.objectStore('visits').indexNames].sort()).toEqual(['page-time', 'time']);
    expect(tx.objectStore('visits').index('page-time').unique).toBe(true);
    expect([...tx.objectStore('jobs').indexNames].sort()).toEqual(['state-host-lastVisit', 'state-notBefore']);
    await tx.done;
  });
});

describe('each store', () => {
  it('pages: by key, by site in order of last visit, and by last visit', async () => {
    const { db } = await fresh();
    await seed(db);
    expect(await db.get('pages', 'wiki:it:Roma')).toEqual(PAGES[0]);
    const wiki = await db.getAllFromIndex('pages', 'site-lastVisit', IDBKeyRange.bound(['wikipedia', -Infinity], ['wikipedia', Infinity]));
    expect(wiki.map((p) => p.key)).toEqual(['wiki:en:Rome', 'wiki:it:Roma']);
    const recent = await db.getAllFromIndex('pages', 'lastVisit');
    expect(recent.map((p) => p.lastVisit)).toEqual([100, 200, 300, 400]);
  });

  it('pages: the language is part of the key, so the Italian and English Rome are two records', async () => {
    const { db } = await fresh();
    await seed(db);
    expect(await db.count('pages')).toBe(PAGES.length);
  });

  it('visits: numbered on insertion, by page in order of time, and by time', async () => {
    const { db } = await fresh();
    await seed(db);
    const all = await db.getAll('visits');
    expect(all.map((v) => v.id)).toEqual([1, 2, 3, 4]);
    expect(all[0]).toEqual({ ...VISITS[0], id: 1 });
    const roma = await db.getAllFromIndex('visits', 'page-time', IDBKeyRange.bound(['wiki:it:Roma', -Infinity], ['wiki:it:Roma', Infinity]));
    expect(roma.map((v) => v.time)).toEqual([50, 300]);
    const window = await db.getAllFromIndex('visits', 'time', IDBKeyRange.bound(100, 250));
    expect(window.map((v) => v.page)).toEqual(['wiki:en:Rome', 'treccani:enciclopedia/roma']);
  });

  it('visits: a second visit to one page at the same millisecond is refused, and the whole write with it', async () => {
    const { db } = await fresh();
    await seed(db);
    const again = write(db, ['visits', 'pages'], async (tx) => {
      await tx.objectStore('pages').put(page('wiki:it:Milano', 'wikipedia', 900));
      await tx.objectStore('visits').add({ page: 'wiki:it:Roma', time: 300, how: 'other', source: 'history' });
    });
    await expect(again).rejects.toMatchObject({ name: 'ConstraintError' });
    expect(await db.count('visits')).toBe(VISITS.length);
    expect(await db.get('pages', 'wiki:it:Milano')).toBeUndefined();
  });

  it('aliases: a key resolves to its canonical key', async () => {
    const { db } = await fresh();
    await seed(db);
    expect(await db.get('aliases', 'wiki:it:Urbe')).toEqual(ALIAS);
  });

  it('facts: link hashes come back as exact 53-bit values in a Float64Array', async () => {
    const { db } = await fresh();
    await seed(db);
    const facts = await db.get('facts', 'wiki:it:Roma');
    expect(facts).toEqual(FACTS);
    expect(facts?.linkHashes).toBeInstanceOf(Float64Array);
    expect(facts?.linkHashes[0]).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('jobs: keyed by page and step, queued by state and due time', async () => {
    const { db } = await fresh();
    await seed(db);
    expect(await db.get('jobs', ['wiki:it:Roma', 'wiki-links'])).toEqual(JOBS[1]);
    const due = await db.getAllFromIndex('jobs', 'state-notBefore', IDBKeyRange.bound(['waiting', -Infinity], ['waiting', 50]));
    expect(due.map((j) => j.step)).toEqual(['wiki-links', 'wiki-meta']);
    expect(due.map((j) => j.notBefore)).toEqual([10, 30]);
    // Every step of one page, as removing or merging a page needs.
    const ofRome = await db.getAll('jobs', IDBKeyRange.bound(['wiki:en:Rome'], ['wiki:en:Rome', []]));
    expect(ofRome.map((j) => j.step)).toEqual(['concept', 'wiki-meta']);
  });

  it('overrides, removed, reading, derived and meta: by key or by name', async () => {
    const { db } = await fresh();
    await seed(db);
    expect(await db.get('overrides', 'wiki:it:Roma')).toEqual(OVERRIDE);
    expect(await db.get('removed', 'wiki:en:Rome')).toEqual(REMOVED);
    expect(await db.get('reading', 'wiki:it:Roma')).toEqual(READING);
    expect(await db.get('derived', 'positions')).toEqual(DERIVED);
    expect(await db.get('meta', 'settings')).toEqual(SETTING);
  });
});

describe('transactions', () => {
  it('keep nothing of a write whose function throws', async () => {
    const { db } = await fresh();
    const failed = write(db, ['pages'], async (tx) => {
      await tx.objectStore('pages').put(ROMA);
      throw new Error('stop');
    });
    await expect(failed).rejects.toThrow('stop');
    expect(await db.count('pages')).toBe(0);
  });

  it('announce a committed write on the changes channel, with its database and stores, and not a failed one', async () => {
    const { db, name } = await fresh();
    const heard: ArchiveChange[] = [];
    const stop = onArchiveChange((change) => heard.push(change));
    try {
      await expect(
        write(db, ['pages'], async (tx) => {
          await tx.objectStore('pages').put(ROMA);
          throw new Error('stop');
        }),
      ).rejects.toThrow('stop');
      await read(db, ['pages'], (tx) => tx.objectStore('pages').count());
      await write(db, ['pages', 'visits'], async (tx) => {
        await tx.objectStore('pages').put(ROMA);
      });
      await vi.waitFor(() => {
        expect(heard).toEqual([{ db: name, stores: ['pages', 'visits'] }]);
      });
    } finally {
      stop();
    }
  });

  it('return what the function returns', async () => {
    const { db } = await fresh();
    await seed(db);
    expect(await read(db, ['pages'], (tx) => tx.objectStore('pages').count())).toBe(PAGES.length);
  });

  it('turn a full quota into a QuotaError and keep nothing of the write', async () => {
    const { db } = await fresh();
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    const full = write(db, ['pages', 'visits'], async (tx) => {
      await tx.objectStore('visits').add({ ...ROMA_VISIT });
      await tx.objectStore('pages').put(ROMA);
    });
    await expect(full).rejects.toBeInstanceOf(QuotaError);
    vi.restoreAllMocks();
    expect(await db.count('visits')).toBe(0);
  });

  it('recognise a full quota reported only by the aborted transaction', () => {
    const abort = new DOMException('aborted', 'AbortError');
    const quota = new DOMException('Quota exceeded', 'QuotaExceededError');
    const error = toDbError(abort, quota);
    expect(error).toBeInstanceOf(QuotaError);
    expect((error as QuotaError).cause).toBe(quota);
    expect(toDbError(abort, null)).toBe(abort);
  });
});

/** The version after today's, which the tests below add. */
const NEXT = DB_VERSION + 1;

/** A test next version: a new index, and a field computed for every page by a cursor. */
const toNext: Migration = async (_db, tx) => {
  tx.objectStore('visits').createIndex('source', 'source');
  let cursor = await tx.objectStore('pages').openCursor();
  while (cursor) {
    const value = cursor.value as Page;
    await cursor.update({ ...value, migrated: value.visitCount * 10 });
    cursor = await cursor.continue();
  }
};

describe('migrations', () => {
  it('take an archive from version 1, as the first preview wrote it, to today and keep every record, with the queue lanes', async () => {
    const { db: v1, name } = await fresh(MIGRATIONS.slice(0, 1));
    expect(v1.version).toBe(1);
    await seed(v1);
    const before = await dump(v1);
    v1.close();

    const { db: today } = await fresh(MIGRATIONS, name);
    expect(today.version).toBe(DB_VERSION);
    const schemaVersion = { name: 'schemaVersion', value: DB_VERSION };
    const meta = (before['meta'] as { name: string }[]).map((m) => (m.name === schemaVersion.name ? schemaVersion : m));
    expect(await dump(today)).toEqual({ ...before, meta });
    // The lane of one host, the oldest last visit first.
    const range = IDBKeyRange.bound(['waiting', 'it.wikipedia.org', -Infinity], ['waiting', 'it.wikipedia.org', Infinity]);
    const lane = await today.getAllFromIndex('jobs', 'state-host-lastVisit', range);
    expect(lane.map((j) => j.step)).toEqual(['wiki-links', 'wiki-meta']);
  });

  it('take an archive from today to a next version and keep every record', async () => {
    const { db: v1, name } = await fresh(MIGRATIONS);
    expect(v1.version).toBe(DB_VERSION);
    await seed(v1);
    const before = await dump(v1);
    v1.close();

    const { db: v2 } = await fresh([...MIGRATIONS, toNext], name);
    expect(v2.version).toBe(NEXT);
    expect(await v2.get('meta', 'schemaVersion')).toEqual({ name: 'schemaVersion', value: NEXT });
    const after = await dump(v2);
    for (const store of STORE_NAMES) {
      if (store === 'pages' || store === 'meta') continue;
      expect(after[store], store).toEqual(before[store]);
    }
    expect(after['pages']).toEqual(PAGES.map((p) => ({ ...p, migrated: p.visitCount * 10 })).sort((a, b) => (a.key < b.key ? -1 : 1)));
    expect(after['meta']).toContainEqual(SETTING);
    // The new index, unknown to today's schema type, works on the records that were there before it.
    const fromHistory = await (v2 as unknown as IDBPDatabase).getAllFromIndex('visits', 'source', 'history');
    expect(fromHistory).toHaveLength(1);
  });

  it('roll a failed migration back and leave the archive at its old version', async () => {
    const { db: v1, name } = await fresh(MIGRATIONS);
    await seed(v1);
    const before = await dump(v1);
    v1.close();

    const broken: Migration = async (_db, tx) => {
      tx.objectStore('visits').createIndex('source', 'source');
      await tx.objectStore('pages').clear();
      throw new Error('bad migration');
    };
    const failed = openArchive({ name, migrations: [...MIGRATIONS, broken] });
    await expect(failed).rejects.toBeInstanceOf(MigrationError);
    await expect(failed).rejects.toMatchObject({ toVersion: NEXT, cause: new Error('bad migration') });

    const { db: again } = await fresh(MIGRATIONS, name);
    expect(again.version).toBe(DB_VERSION);
    expect(await dump(again)).toEqual(before);
    expect([...again.transaction('visits').store.indexNames]).not.toContain('source');
  });
});

describe('a newer version opened beside an older one', () => {
  it('closes the older connection, which asks to reload, and upgrades without being blocked', async () => {
    const name = `test-${String(++counter)}`;
    const onClose = vi.fn();
    const old = await openArchive({ name, migrations: MIGRATIONS, onClose });
    open.push(old);
    await seed(old);

    const onBlocked = vi.fn();
    const newer = await openArchive({ name, migrations: [...MIGRATIONS, toNext], onBlocked });
    open.push(newer);

    expect(newer.version).toBe(NEXT);
    expect(onClose).toHaveBeenCalledWith('versionchange');
    expect(onBlocked).not.toHaveBeenCalled();
    expect(await newer.count('visits')).toBe(VISITS.length);
    // The old tab can no longer write with its old schema.
    await expect(read(old, ['pages'], (tx) => tx.objectStore('pages').count())).rejects.toBeInstanceOf(ArchiveClosedError);
  });

  it('reports a connection that does not close, and upgrades once it does', async () => {
    const name = `test-${String(++counter)}`;
    (await fresh(MIGRATIONS, name)).db.close();
    // A connection without our version-change handling, as a stuck one would be.
    const stuck = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, DB_VERSION);
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        reject(request.error ?? new Error('open failed'));
      };
    });

    const blocked = new Promise<number>((resolve) => {
      void openArchive({ name, migrations: [...MIGRATIONS, toNext], onBlocked: resolve }).then((db) => open.push(db));
    });
    expect(await blocked).toBe(NEXT);
    stuck.close();

    const { db } = await fresh([...MIGRATIONS, toNext], name);
    expect(db.version).toBe(NEXT);
  });
});
