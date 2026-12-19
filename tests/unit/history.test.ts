// The Chrome history import (src/import/history.ts), on a fake `chrome.history` and
// fake-indexeddb. Each history below is shaped as Chromium writes it, as measured for task 2.3
// (docs/decisions.md): a link followed in a tab refers to the visit the tab showed; a typed address
// and a link opened in a new tab refer to "0"; a step back repeats the transition and the referrer
// of the entry it returns to; an in-page change of address refers to whatever its document's load
// referred to.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { identifyPage } from '../../src/core/keys';
import type { Visit } from '../../src/core/types';
import { openArchive, read, STORE_NAMES, type ArchiveDb } from '../../src/db/index';
import { recordVisits, removePage, type VisitInput } from '../../src/db/record';
import { run, scan, type HistoryApi, type HistoryVisit, type ImportProgress } from '../../src/import/history';

let counter = 0;
const open: ArchiveDb[] = [];

async function fresh(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `history-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

const T0 = Date.UTC(2026, 8, 1, 9, 0, 0);
const SECOND = 1000;

const ELENCO = 'https://it.wikipedia.org/wiki/Elenco_di_grandezze_di_prova';
const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';
const TERMODINAMICA = 'https://it.wikipedia.org/wiki/Termodinamica';
const DISORDINE = 'https://it.wikipedia.org/wiki/Disordine';
const REDIRECT = 'https://it.wikipedia.org/wiki/Teoria_del_calore';
const MOBILE_ENTROPIA = 'https://it.m.wikipedia.org/wiki/Entropia';
const TRECCANI_ENTROPIA = 'https://www.treccani.it/enciclopedia/entropia/';
const TRECCANI_CALORE = 'https://www.treccani.it/enciclopedia/calore/';
const ILPOST = 'https://www.ilpost.it/2026/08/30/una-notizia-di-prova/';
const SEARCH = 'https://www.example.com/search?q=entropia';

function key(url: string): string {
  const identity = identifyPage(url);
  if (identity === null) throw new Error(`${url} is no tracked page`);
  return identity.key;
}

/** A visit in the fake history: its id, the visit it refers to (0 for none), seconds after T0. */
interface FakeVisit {
  id: number;
  ref?: number;
  transition?: string;
  at: number;
  /** False for a visit synced from another device. */
  local?: boolean;
}

interface FakeEntry {
  url: string;
  title?: string;
  visits: FakeVisit[];
}

/** A fake `chrome.history` over `entries`, counting its calls. */
function fakeHistory(entries: FakeEntry[]) {
  const calls = { searches: [] as unknown[], getVisits: 0, inFlight: 0, maxInFlight: 0 };
  const api: HistoryApi = {
    search(query) {
      calls.searches.push(query);
      return Promise.resolve(entries.map(({ url, title }) => (title === undefined ? { url } : { url, title })));
    },
    async getVisits({ url }) {
      calls.getVisits++;
      calls.inFlight++;
      calls.maxInFlight = Math.max(calls.maxInFlight, calls.inFlight);
      await new Promise((resolve) => setTimeout(resolve, 0));
      calls.inFlight--;
      return entries
        .filter((entry) => entry.url === url)
        .flatMap((entry) =>
          entry.visits.map(
            (visit): HistoryVisit => ({
              visitId: String(visit.id),
              referringVisitId: String(visit.ref ?? 0),
              transition: visit.transition ?? 'link',
              visitTime: T0 + visit.at * SECOND,
              isLocal: visit.local ?? true,
            }),
          ),
        );
    },
  };
  return { api, calls };
}

async function visits(db: ArchiveDb): Promise<Visit[]> {
  return read(db, ['visits'], (tx) => tx.objectStore('visits').index('time').getAll());
}

/** Every visit as `[page, from, how]`, oldest first. */
async function trail(db: ArchiveDb): Promise<[string, string | undefined, string][]> {
  return (await visits(db)).map((visit) => [visit.page, visit.from, visit.how]);
}

/** Every record of the archive, visits without their ids. */
async function dump(db: ArchiveDb) {
  return read(db, STORE_NAMES, async (tx) => {
    const [pages, all, aliases, removed] = await Promise.all([
      tx.objectStore('pages').getAll(),
      tx.objectStore('visits').index('page-time').getAll(),
      tx.objectStore('aliases').getAll(),
      tx.objectStore('removed').getAll(),
    ]);
    for (const visit of all) delete visit.id;
    return { pages, visits: all, aliases, removed };
  });
}

/** Scans and imports every site found. */
async function importAll(db: ArchiveDb, api: HistoryApi) {
  const scanned = await scan(api, db);
  const report = await run(db, scanned, { sites: scanned.sites.map((site) => site.site) });
  return { scanned, report };
}

describe('scan', () => {
  it('reads the whole history in one search, and the visits of tracked addresses only, 50 at a time', async () => {
    const entries: FakeEntry[] = Array.from({ length: 120 }, (_, i) => ({
      url: `https://it.wikipedia.org/wiki/Grandezza_di_prova_${String(i)}`,
      visits: [{ id: i + 1, transition: 'typed', at: i * 10 }],
    }));
    entries.push({ url: SEARCH, visits: [{ id: 500, transition: 'typed', at: 0 }] });
    const { api, calls } = fakeHistory(entries);
    const scanned = await scan(api, await fresh());
    // Without `startTime` Chrome searches the last 24 hours only, without `maxResults` 100 entries.
    expect(calls.searches).toEqual([{ text: '', startTime: 0, maxResults: 0 }]);
    expect(calls.getVisits).toBe(120);
    expect(calls.maxInFlight).toBe(50);
    expect(scanned.sites.map((site) => [site.site, site.pages, site.visits])).toEqual([['wikipedia', 120, 120]]);
  });

  it('says per site how many pages and visits, from when to when, and how many the archive already has or skips as removed, writing nothing', async () => {
    const db = await fresh();
    const { api } = fakeHistory([
      { url: ENTROPIA, title: 'Entropia - Wikipedia', visits: [{ id: 1, transition: 'typed', at: 0 }, { id: 4, transition: 'typed', at: 600 }] },
      { url: CALORE, visits: [{ id: 2, ref: 1, at: 30 }] },
      { url: DISORDINE, visits: [{ id: 3, ref: 1, at: 60 }] },
      { url: TRECCANI_ENTROPIA, visits: [{ id: 5, transition: 'typed', at: 900 }] },
      { url: ILPOST, visits: [{ id: 6, transition: 'typed', at: 1200 }] },
    ]);
    // Calore was tracked live, 2 ms off history's time; Disordine was removed after its visit.
    await recordVisits(db, [
      { url: CALORE, time: T0 + 30 * SECOND + 2, how: 'link', source: 'live' },
      { url: DISORDINE, time: T0 + 60 * SECOND, how: 'link', source: 'live' },
    ]);
    await removePage(db, key(DISORDINE), T0 + 100 * SECOND);
    const before = await dump(db);

    const scanned = await scan(api, db);
    expect(scanned.sites).toEqual([
      { site: 'wikipedia', pages: 3, visits: 4, first: T0, last: T0 + 600 * SECOND, added: 2, known: 1, removed: 1 },
      { site: 'treccani', pages: 1, visits: 1, first: T0 + 900 * SECOND, last: T0 + 900 * SECOND, added: 1, known: 0, removed: 0 },
      { site: 'ilpost', pages: 1, visits: 1, first: T0 + 1200 * SECOND, last: T0 + 1200 * SECOND, added: 1, known: 0, removed: 0 },
    ]);
    expect(await dump(db)).toEqual(before);
  });

  it('lists the owner’s sites after the default ones, by host', async () => {
    const { api } = fakeHistory([
      { url: 'https://www.zeta.example/a', visits: [{ id: 1, transition: 'typed', at: 0 }] },
      { url: 'https://blog.alfa.example/b', visits: [{ id: 2, transition: 'typed', at: 1 }] },
      { url: ENTROPIA, visits: [{ id: 3, transition: 'typed', at: 2 }] },
    ]);
    const scanned = await scan(api, await fresh(), { custom: [{ host: 'zeta.example' }, { host: 'alfa.example' }] });
    expect(scanned.sites.map((site) => site.site)).toEqual(['wikipedia', 'alfa.example', 'zeta.example']);
  });

  it('reads nothing when its signal is already aborted, and stops after the group of addresses being read when aborted then', async () => {
    const entries: FakeEntry[] = Array.from({ length: 120 }, (_, i) => ({
      url: `https://it.wikipedia.org/wiki/Grandezza_di_prova_${String(i)}`,
      visits: [{ id: i + 1, transition: 'typed', at: i * 10 }],
    }));
    const before = fakeHistory(entries);
    const aborted = new AbortController();
    aborted.abort(new Error('cancelled by the owner'));
    await expect(scan(before.api, await fresh(), { signal: aborted.signal })).rejects.toThrow('cancelled by the owner');
    expect(before.calls.searches).toEqual([]);

    const during = fakeHistory(entries);
    const controller = new AbortController();
    const getVisits = during.api.getVisits.bind(during.api);
    during.api.getVisits = (details) => {
      controller.abort(new Error('cancelled by the owner'));
      return getVisits(details);
    };
    await expect(scan(during.api, await fresh(), { signal: controller.signal })).rejects.toThrow('cancelled by the owner');
    expect(during.calls.getVisits).toBe(50);
  });
});

describe('the visits history gives', () => {
  it('a link followed in the same tab comes from the page the tab showed; titles lose the site’s name', async () => {
    const db = await fresh();
    const { api } = fakeHistory([
      { url: ENTROPIA, title: 'Entropia - Wikipedia', visits: [{ id: 1, transition: 'typed', at: 0 }] },
      { url: TERMODINAMICA, title: 'Termodinamica - Wikipedia', visits: [{ id: 2, ref: 1, at: 10 }] },
      { url: CALORE, title: 'Calore - Wikipedia', visits: [{ id: 3, ref: 2, at: 20 }] },
    ]);
    await importAll(db, api);
    expect(await trail(db)).toEqual([
      [key(ENTROPIA), undefined, 'typed'],
      [key(TERMODINAMICA), key(ENTROPIA), 'link'],
      [key(CALORE), key(TERMODINAMICA), 'link'],
    ]);
    const pages = await read(db, ['pages'], (tx) => tx.objectStore('pages').getAll());
    expect(pages.map((page) => page.title).sort()).toEqual(['Calore', 'Entropia', 'Termodinamica']);
    expect((await visits(db)).every((visit) => visit.source === 'history')).toBe(true);
  });

  it('a link opened in a new tab refers to "0": the visit is imported without an origin', async () => {
    const db = await fresh();
    const { api } = fakeHistory([
      { url: ENTROPIA, visits: [{ id: 1, transition: 'typed', at: 0 }] },
      { url: CALORE, visits: [{ id: 2, ref: 0, at: 10 }] },
      // Opened again in a new tab later: a visit of its own, though it refers to "0" again.
      { url: TERMODINAMICA, visits: [{ id: 3, ref: 0, at: 20 }, { id: 4, ref: 0, at: 300 }] },
    ]);
    await importAll(db, api);
    expect(await trail(db)).toEqual([
      [key(ENTROPIA), undefined, 'typed'],
      [key(CALORE), undefined, 'link'],
      [key(TERMODINAMICA), undefined, 'link'],
      [key(TERMODINAMICA), undefined, 'link'],
    ]);
  });

  it('a link whose referrer is not a tracked page, or not in history, has no origin', async () => {
    const db = await fresh();
    const { api } = fakeHistory([
      { url: SEARCH, visits: [{ id: 1, transition: 'typed', at: 0 }] },
      { url: ENTROPIA, visits: [{ id: 2, ref: 1, at: 10 }] },
      // Its referrer expired from history.
      { url: CALORE, visits: [{ id: 9, ref: 7, at: 20 }] },
    ]);
    await importAll(db, api);
    expect(await trail(db)).toEqual([
      [key(ENTROPIA), undefined, 'link'],
      [key(CALORE), undefined, 'link'],
    ]);
  });

  it('subframe and reload visits are skipped, and a link followed after a reload comes from the reloaded page', async () => {
    const db = await fresh();
    const { api } = fakeHistory([
      { url: ENTROPIA, visits: [{ id: 1, transition: 'typed', at: 0 }, { id: 2, transition: 'reload', at: 30 }] },
      // An article shown in a frame of another page.
      { url: TERMODINAMICA, visits: [{ id: 3, ref: 1, transition: 'manual_subframe', at: 40 }, { id: 4, ref: 1, transition: 'auto_subframe', at: 41 }] },
      { url: CALORE, visits: [{ id: 5, ref: 2, at: 60 }] },
      // A page whose only visit left in history is a reload, its load having expired: not
      // recorded, so no origin either.
      { url: DISORDINE, visits: [{ id: 6, ref: 99, transition: 'reload', at: 120 }] },
      { url: REDIRECT, visits: [{ id: 7, ref: 6, at: 150 }] },
    ]);
    const { report } = await importAll(db, api);
    expect(await trail(db)).toEqual([
      [key(ENTROPIA), undefined, 'typed'],
      [key(CALORE), key(ENTROPIA), 'link'],
      [key(REDIRECT), undefined, 'link'],
    ]);
    expect(report).toEqual({ added: 3, known: 0, skipped: 0, invalid: 0, cancelled: false });
  });

  it('a section jump is no visit, in a page reached by a link or typed, but a link to a section of another page is', async () => {
    const db = await fresh();
    const { api } = fakeHistory([
      { url: ENTROPIA, visits: [{ id: 1, transition: 'typed', at: 0 }] },
      // Each jump refers to what the load of its document referred to.
      { url: `${ENTROPIA}#Storia`, visits: [{ id: 2, ref: 0, at: 30 }] },
      { url: CALORE, visits: [{ id: 3, ref: 1, at: 60 }] },
      { url: `${CALORE}#Storia`, visits: [{ id: 4, ref: 1, at: 90 }] },
      { url: `${CALORE}#Voci_correlate`, visits: [{ id: 5, ref: 1, at: 120 }] },
      // A link in Calore to a section of Termodinamica, then one typed with a section.
      { url: `${TERMODINAMICA}#Principi`, visits: [{ id: 6, ref: 3, at: 150 }] },
      { url: `${DISORDINE}#Storia`, visits: [{ id: 7, transition: 'typed', at: 180 }] },
    ]);
    await importAll(db, api);
    expect(await trail(db)).toEqual([
      [key(ENTROPIA), undefined, 'typed'],
      [key(CALORE), key(ENTROPIA), 'link'],
      [key(TERMODINAMICA), key(CALORE), 'link'],
      [key(DISORDINE), undefined, 'typed'],
    ]);
  });

  it('a step back to a page reached by a link is no visit, and the next link comes from that page', async () => {
    const db = await fresh();
    const { api } = fakeHistory([
      { url: ENTROPIA, visits: [{ id: 1, transition: 'typed', at: 0 }] },
      // Back to Calore from Termodinamica: the same transition and referrer as its first visit.
      { url: CALORE, visits: [{ id: 2, ref: 1, at: 30 }, { id: 4, ref: 1, at: 90 }] },
      { url: TERMODINAMICA, visits: [{ id: 3, ref: 2, at: 60 }] },
      { url: DISORDINE, visits: [{ id: 5, ref: 4, at: 120 }] },
    ]);
    await importAll(db, api);
    expect(await trail(db)).toEqual([
      [key(ENTROPIA), undefined, 'typed'],
      [key(CALORE), key(ENTROPIA), 'link'],
      [key(TERMODINAMICA), key(CALORE), 'link'],
      [key(DISORDINE), key(CALORE), 'link'],
    ]);
  });

  it('a link followed after a step back that restored the page from the back-forward cache comes from that page', async () => {
    const db = await fresh();
    // As Chromium wrote it: links followed in Entropia refer to the visit that loaded its
    // document, the reload (5), before and after the step back (10) from Calore.
    const { api } = fakeHistory([
      { url: ELENCO, visits: [{ id: 3, transition: 'typed', at: 0 }] },
      {
        url: ENTROPIA,
        visits: [
          { id: 4, ref: 3, at: 0.6 },
          { id: 5, ref: 3, transition: 'reload', at: 0.77 },
        ],
      },
      { url: `${ENTROPIA}#Storia`, visits: [{ id: 6, ref: 3, at: 0.835 }, { id: 10, ref: 3, at: 1.322 }] },
      { url: TERMODINAMICA, visits: [{ id: 7, ref: 0, at: 0.99 }] },
      { url: REDIRECT, visits: [{ id: 8, ref: 5, at: 1.165 }] },
      { url: CALORE, visits: [{ id: 9, ref: 5, at: 1.18 }] },
      { url: DISORDINE, visits: [{ id: 11, ref: 5, at: 1.474 }] },
    ]);
    const { report } = await importAll(db, api);
    expect(await trail(db)).toEqual([
      [key(ELENCO), undefined, 'typed'],
      [key(ENTROPIA), key(ELENCO), 'link'],
      [key(TERMODINAMICA), undefined, 'link'],
      [key(REDIRECT), key(ENTROPIA), 'link'],
      [key(CALORE), key(ENTROPIA), 'link'],
      [key(DISORDINE), key(ENTROPIA), 'link'],
    ]);
    expect(report).toEqual({ added: 6, known: 0, skipped: 0, invalid: 0, cancelled: false });
  });

  it('visits sharing a referrer that is not a tracked page have no origin, rather than one from each other', async () => {
    const db = await fresh();
    // Two results of one search page, the second followed after a step back to the search.
    const { api } = fakeHistory([
      { url: SEARCH, visits: [{ id: 1, transition: 'typed', at: 0 }, { id: 3, transition: 'typed', at: 40 }] },
      { url: ENTROPIA, visits: [{ id: 2, ref: 1, at: 10 }] },
      { url: CALORE, visits: [{ id: 4, ref: 1, at: 50 }] },
    ]);
    await importAll(db, api);
    expect(await trail(db)).toEqual([
      [key(ENTROPIA), undefined, 'link'],
      [key(CALORE), undefined, 'link'],
    ]);
  });

  it('an in-page change to another page comes from the page the tab showed, and an address fixed while loading from where the load came from', async () => {
    const db = await fresh();
    const { api } = fakeHistory([
      { url: ENTROPIA, visits: [{ id: 1, transition: 'typed', at: 0 }] },
      // MediaWiki's redirect: the target's address is put in place 15 ms after the load.
      { url: REDIRECT, title: 'Calore - Wikipedia', visits: [{ id: 2, ref: 1, at: 10 }] },
      { url: CALORE, visits: [{ id: 3, ref: 1, at: 10.015 }] },
      // Treccani is a single-page application: its links change the address with pushState.
      { url: TRECCANI_ENTROPIA, visits: [{ id: 4, ref: 3, at: 60 }] },
      { url: TRECCANI_CALORE, visits: [{ id: 5, ref: 3, at: 90 }] },
      { url: 'https://www.treccani.it/enciclopedia/energia/', visits: [{ id: 6, ref: 3, at: 120 }] },
    ]);
    await importAll(db, api);
    expect(await trail(db)).toEqual([
      [key(ENTROPIA), undefined, 'typed'],
      [key(REDIRECT), key(ENTROPIA), 'link'],
      [key(CALORE), key(ENTROPIA), 'link'],
      [key(TRECCANI_ENTROPIA), key(CALORE), 'link'],
      [key(TRECCANI_CALORE), key(TRECCANI_ENTROPIA), 'link'],
      ['treccani:enciclopedia/energia', key(TRECCANI_CALORE), 'link'],
    ]);
  });

  it('visits from other devices are imported, their origin taken only from visits of other devices', async () => {
    const db = await fresh();
    const { api } = fakeHistory([
      { url: ENTROPIA, visits: [{ id: 1, transition: 'typed', at: 0 }] },
      // Read on the phone: a mobile address, the same page.
      { url: MOBILE_ENTROPIA, visits: [{ id: 10, transition: 'typed', at: 3600, local: false }] },
      { url: 'https://it.m.wikipedia.org/wiki/Calore', visits: [{ id: 11, ref: 10, at: 3630, local: false }] },
      // A synced visit referring to a local visit's id cannot be right: no origin.
      { url: 'https://it.m.wikipedia.org/wiki/Disordine', visits: [{ id: 12, ref: 1, at: 3660, local: false }] },
    ]);
    const { report } = await importAll(db, api);
    expect(report.added).toBe(4);
    expect(await trail(db)).toEqual([
      [key(ENTROPIA), undefined, 'typed'],
      [key(ENTROPIA), undefined, 'typed'],
      [key(CALORE), key(ENTROPIA), 'link'],
      [key(DISORDINE), undefined, 'link'],
    ]);
    expect((await visits(db)).map((visit) => visit.time)).toEqual([T0, T0 + 3600 * SECOND, T0 + 3630 * SECOND, T0 + 3660 * SECOND]);
  });

  it('an origin on a site not imported is left out, and kept when that site is imported too', async () => {
    const entries: FakeEntry[] = [
      { url: TRECCANI_ENTROPIA, visits: [{ id: 1, transition: 'typed', at: 0 }] },
      { url: ENTROPIA, visits: [{ id: 2, ref: 1, at: 30 }] },
    ];
    const only = await fresh();
    const scannedOnly = await scan(fakeHistory(entries).api, only);
    await run(only, scannedOnly, { sites: ['wikipedia'] });
    expect(await trail(only)).toEqual([[key(ENTROPIA), undefined, 'link']]);

    const both = await fresh();
    await importAll(both, fakeHistory(entries).api);
    expect(await trail(both)).toEqual([
      [key(TRECCANI_ENTROPIA), undefined, 'typed'],
      [key(ENTROPIA), key(TRECCANI_ENTROPIA), 'link'],
    ]);
  });
});

describe('run', () => {
  // Five visits of five pages, a minute apart, each from the one before.
  const chain: FakeEntry[] = [ENTROPIA, CALORE, TERMODINAMICA, DISORDINE, REDIRECT].map((url, i) => ({
    url,
    visits: [{ id: i + 1, ref: i, transition: i === 0 ? 'typed' : 'link', at: i * 60 }],
  }));

  it('writes in batches and reports progress after each', async () => {
    const db = await fresh();
    const scanned = await scan(fakeHistory(chain).api, db);
    const progress: ImportProgress[] = [];
    const report = await run(db, scanned, { sites: ['wikipedia'], batchSize: 2, onProgress: (p) => progress.push(p) });
    expect(progress.map((p) => [p.done, p.total, p.counts.added])).toEqual([
      [2, 5, 2],
      [4, 5, 4],
      [5, 5, 5],
    ]);
    expect(report).toEqual({ added: 5, known: 0, skipped: 0, invalid: 0, cancelled: false });
  });

  it('stops after the batch being written when cancelled, and running again completes the archive', async () => {
    const db = await fresh();
    const scanned = await scan(fakeHistory(chain).api, db);
    const controller = new AbortController();
    const report = await run(db, scanned, {
      sites: ['wikipedia'],
      batchSize: 2,
      signal: controller.signal,
      onProgress: () => {
        controller.abort();
      },
    });
    expect(report).toEqual({ added: 2, known: 0, skipped: 0, invalid: 0, cancelled: true });
    expect(await visits(db)).toHaveLength(2);

    const again = await run(db, await scan(fakeHistory(chain).api, db), { sites: ['wikipedia'] });
    expect(again).toEqual({ added: 3, known: 2, skipped: 0, invalid: 0, cancelled: false });

    const whole = await fresh();
    await importAll(whole, fakeHistory(chain).api);
    expect(await dump(db)).toEqual(await dump(whole));
  });

  it('a second import adds nothing and changes nothing', async () => {
    const db = await fresh();
    const { api } = fakeHistory(chain);
    await importAll(db, api);
    const before = await dump(db);
    const { scanned, report } = await importAll(db, api);
    expect(scanned.sites).toMatchObject([{ site: 'wikipedia', visits: 5, added: 0, known: 5 }]);
    expect(report).toEqual({ added: 0, known: 5, skipped: 0, invalid: 0, cancelled: false });
    expect(await dump(db)).toEqual(before);
  });

  it('importing visits live tracking already recorded adds nothing', async () => {
    const db = await fresh();
    // Live tracking's times differ from history's by 1 to 3 ms (BRIEF.md section 3).
    const live: VisitInput[] = [
      { url: ENTROPIA, time: T0 + 2, how: 'typed', source: 'live' },
      { url: CALORE, time: T0 + 60 * SECOND + 1, fromUrl: ENTROPIA, how: 'link', source: 'live' },
      { url: TERMODINAMICA, time: T0 + 120 * SECOND + 3, fromUrl: CALORE, how: 'newtab', source: 'live' },
    ];
    await recordVisits(db, live);
    const before = await trail(db);
    const { report } = await importAll(
      db,
      fakeHistory([
        { url: ENTROPIA, visits: [{ id: 1, transition: 'typed', at: 0 }] },
        { url: `${ENTROPIA}#Storia`, visits: [{ id: 2, ref: 0, at: 30 }] },
        { url: CALORE, visits: [{ id: 3, ref: 1, at: 60 }, { id: 4, ref: 1, transition: 'reload', at: 90 }] },
        // Opened in a new tab: history lost the origin that live tracking kept.
        { url: TERMODINAMICA, visits: [{ id: 5, ref: 0, at: 120 }] },
      ]).api,
    );
    expect(report).toEqual({ added: 0, known: 3, skipped: 0, invalid: 0, cancelled: false });
    // The same visits, with live tracking's origin and source. Each keeps the span of its two
    // reports (BRIEF.md section 5), so the order of sources does not matter.
    expect(await trail(db)).toEqual(before);
    const after = await visits(db);
    expect(after.map((visit) => [visit.source, visit.time, visit.until])).toEqual([
      ['live', T0, T0 + 2],
      ['live', T0 + 60 * SECOND, T0 + 60 * SECOND + 1],
      ['live', T0 + 120 * SECOND, T0 + 120 * SECOND + 3],
    ]);
  });
});
