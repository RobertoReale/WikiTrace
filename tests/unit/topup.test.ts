// The automatic top-up (src/import/topup.ts) on fake-indexeddb, with a fake `chrome.history` that
// answers `search` by its `startTime` as Chrome does: the addresses visited since then.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { identifyPage } from '../../src/core/keys';
import type { Visit } from '../../src/core/types';
import { openArchive, read, write, type ArchiveDb } from '../../src/db/index';
import { removePage } from '../../src/db/record';
import { saveSettings } from '../../src/db/settings';
import { CONTEXT, run, scan, type HistoryApi, type HistoryVisit } from '../../src/import/history';
import { loadTopUp, markHistoryImported, OVERLAP, parseTopUp, TOP_UP_META, topUp } from '../../src/import/topup';

let counter = 0;
const open: ArchiveDb[] = [];

async function fresh(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `topup-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

const T0 = Date.UTC(2026, 8, 1, 9, 0, 0);
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const ELENCO = 'https://it.wikipedia.org/wiki/Elenco_di_grandezze_di_prova';
const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';
const TERMODINAMICA = 'https://it.wikipedia.org/wiki/Termodinamica';
const DISORDINE = 'https://it.wikipedia.org/wiki/Disordine';
const MOBILE_ENTROPIA = 'https://it.m.wikipedia.org/wiki/Entropia';
const TRECCANI_ENTROPIA = 'https://www.treccani.it/enciclopedia/entropia/';
const ILPOST = 'https://www.ilpost.it/2026/08/30/una-notizia-di-prova/';

function key(url: string): string {
  const identity = identifyPage(url);
  if (identity === null) throw new Error(`${url} is no tracked page`);
  return identity.key;
}

/** A visit in the fake history: its id, the visit it refers to (0 for none), its time. */
interface FakeVisit {
  id: number;
  ref?: number;
  transition?: string;
  time: number;
  /** False for a visit synced from another device. */
  local?: boolean;
}

/** A fake `chrome.history`: `visit` adds to it as browsing would. */
function fakeHistory() {
  const entries = new Map<string, FakeVisit[]>();
  const searches: { startTime: number }[] = [];
  const api: HistoryApi = {
    search(query) {
      searches.push({ startTime: query.startTime });
      const urls = [...entries].filter(([, visits]) => visits.some((visit) => visit.time >= query.startTime)).map(([url]) => url);
      return Promise.resolve(urls.map((url) => ({ url })));
    },
    getVisits({ url }) {
      return Promise.resolve(
        (entries.get(url) ?? []).map(
          (visit): HistoryVisit => ({
            visitId: String(visit.id),
            referringVisitId: String(visit.ref ?? 0),
            transition: visit.transition ?? 'link',
            visitTime: visit.time,
            isLocal: visit.local ?? true,
          }),
        ),
      );
    },
  };
  const visit = (url: string, item: FakeVisit): void => {
    const list = entries.get(url) ?? [];
    list.push(item);
    entries.set(url, list);
  };
  return { api, searches, visit };
}

async function visits(db: ArchiveDb): Promise<Visit[]> {
  return read(db, ['visits'], (tx) => tx.objectStore('visits').index('time').getAll());
}

/** Every visit as `[page, from, how]`, oldest first. */
async function trail(db: ArchiveDb): Promise<[string, string | undefined, string][]> {
  return (await visits(db)).map((visit) => [visit.page, visit.from, visit.how]);
}

/** The owner's manual import of every site, as the Import page completes it, read at `readAt`. */
async function manualImport(db: ArchiveDb, api: HistoryApi, readAt: number): Promise<void> {
  const scanned = await scan(api, db);
  await run(db, scanned, { sites: scanned.sites.map((site) => site.site) });
  await markHistoryImported(db, readAt);
}

describe('topUp', () => {
  it('does nothing before the first manual import of Chrome’s history', async () => {
    const db = await fresh();
    const history = fakeHistory();
    history.visit(ENTROPIA, { id: 1, transition: 'typed', time: T0 });
    expect(await topUp(history.api, db, { now: () => T0 + HOUR })).toEqual({ status: 'waiting' });
    expect(history.searches).toEqual([]);
    expect(await visits(db)).toEqual([]);
    expect(await loadTopUp(db)).toEqual({});
  });

  it('brings in the visits made since the manual import, the phone’s included, with their origins, exactly once', async () => {
    const db = await fresh();
    const history = fakeHistory();
    history.visit(ELENCO, { id: 1, transition: 'typed', time: T0 });
    history.visit(ENTROPIA, { id: 2, ref: 1, time: T0 + MINUTE });
    await manualImport(db, history.api, T0 + HOUR);
    const imported = await visits(db);
    expect(imported).toHaveLength(2);

    // Three days later, with the extension off: a link from Entropia, still open, and a page read on the phone.
    history.visit(CALORE, { id: 3, ref: 2, time: T0 + 3 * DAY });
    history.visit(TERMODINAMICA, { id: 4, ref: 3, time: T0 + 3 * DAY + MINUTE });
    history.visit(MOBILE_ENTROPIA, { id: 900, transition: 'typed', time: T0 + 3 * DAY + 2 * MINUTE, local: false });
    const first = await topUp(history.api, db, { now: () => T0 + 3 * DAY + HOUR });
    // The day of overlap reads the manual import's two visits again, and finds them there.
    expect(first).toEqual({
      status: 'done',
      run: { started: T0 + 3 * DAY + HOUR, at: T0 + 3 * DAY + HOUR, added: 3, known: 2, skipped: 0, complete: true },
    });
    expect(await trail(db)).toEqual([
      [key(ELENCO), undefined, 'typed'],
      [key(ENTROPIA), key(ELENCO), 'link'],
      [key(CALORE), key(ENTROPIA), 'link'],
      [key(TERMODINAMICA), key(CALORE), 'link'],
      [key(ENTROPIA), undefined, 'typed'],
    ]);
    expect((await visits(db)).slice(2).every((visit) => visit.source === 'history' && visit.until === undefined)).toBe(true);
    expect(await loadTopUp(db)).toEqual({ cursor: T0 + 3 * DAY + HOUR, last: { ...(first.status === 'done' ? first.run : {}) } });

    const all = await visits(db);
    const second = await topUp(history.api, db, { now: () => T0 + 3 * DAY + 2 * HOUR });
    expect(second.status === 'done' && second.run).toMatchObject({ added: 0, known: 3, complete: true });
    expect(await visits(db)).toEqual(all);
    expect((await loadTopUp(db)).cursor).toBe(T0 + 3 * DAY + 2 * HOUR);
  });

  it('reads from the cursor minus a day of overlap, and a day more only to find origins', async () => {
    const db = await fresh();
    const history = fakeHistory();
    const cursor = T0 + 10 * DAY;
    await manualImport(db, history.api, cursor);
    // Written to history after the manual import read it, though made before: the overlap finds it.
    history.visit(ENTROPIA, { id: 1, transition: 'typed', time: cursor - 2 * HOUR });
    // Older than the overlap: a top-up never goes back that far.
    history.visit(DISORDINE, { id: 2, transition: 'typed', time: cursor - OVERLAP - HOUR });
    history.searches.length = 0;
    const outcome = await topUp(history.api, db, { now: () => cursor + HOUR });
    expect(history.searches).toEqual([{ startTime: cursor - OVERLAP - CONTEXT }]);
    expect(outcome.status === 'done' && outcome.run.added).toBe(1);
    expect(await trail(db)).toEqual([[key(ENTROPIA), undefined, 'typed']]);
  });

  it('keeps an origin read before the overlap when the archive has its page, and drops it when not', async () => {
    const db = await fresh();
    const history = fakeHistory();
    const cursor = T0 + 10 * DAY;
    const early = cursor - OVERLAP - 2 * HOUR;
    history.visit(ENTROPIA, { id: 1, transition: 'typed', time: early });
    await manualImport(db, history.api, cursor);
    // Written to history after the manual import read it, and before the overlap: never imported.
    history.visit(DISORDINE, { id: 2, transition: 'typed', time: early + MINUTE });
    history.visit(CALORE, { id: 3, ref: 1, time: cursor + MINUTE });
    history.visit(TERMODINAMICA, { id: 4, ref: 2, time: cursor + 2 * MINUTE });
    // A link to another site keeps its origin too.
    history.visit(ILPOST, { id: 5, ref: 3, time: cursor + 3 * MINUTE });
    const outcome = await topUp(history.api, db, { now: () => cursor + HOUR });
    expect(outcome.status === 'done' && outcome.run.added).toBe(3);
    expect(await trail(db)).toEqual([
      [key(ENTROPIA), undefined, 'typed'],
      [key(CALORE), key(ENTROPIA), 'link'],
      [key(TERMODINAMICA), undefined, 'link'],
      [key(ILPOST), key(CALORE), 'link'],
    ]);
  });

  it('does nothing when turned off or while tracking is paused, and brings the pause’s visits in after it', async () => {
    const db = await fresh();
    const history = fakeHistory();
    await manualImport(db, history.api, T0);
    history.visit(ENTROPIA, { id: 1, transition: 'typed', time: T0 + DAY });

    await saveSettings(db, { topUp: false });
    expect(await topUp(history.api, db, { now: () => T0 + 2 * DAY })).toEqual({ status: 'off' });
    await saveSettings(db, { topUp: true, paused: true });
    expect(await topUp(history.api, db, { now: () => T0 + 2 * DAY })).toEqual({ status: 'paused' });
    expect(history.searches).toHaveLength(1);
    expect(await visits(db)).toEqual([]);
    expect(await loadTopUp(db)).toEqual({ cursor: T0 });

    await saveSettings(db, { paused: false });
    const outcome = await topUp(history.api, db, { now: () => T0 + 2 * DAY });
    expect(outcome.status === 'done' && outcome.run.added).toBe(1);
    expect(await trail(db)).toEqual([[key(ENTROPIA), undefined, 'typed']]);
  });

  it('leaves out the sites paused one by one, and the pages the owner removed', async () => {
    const db = await fresh();
    const history = fakeHistory();
    history.visit(DISORDINE, { id: 1, transition: 'typed', time: T0 - 2 * HOUR });
    await manualImport(db, history.api, T0);
    await removePage(db, key(DISORDINE), T0);
    // Made before the removal, and written to history late: the overlap finds it, and skips it.
    history.visit(DISORDINE, { id: 2, transition: 'typed', time: T0 - HOUR });
    history.visit(ENTROPIA, { id: 3, transition: 'typed', time: T0 + HOUR });
    history.visit(TRECCANI_ENTROPIA, { id: 4, transition: 'typed', time: T0 + 2 * HOUR });
    await saveSettings(db, { pausedSites: ['treccani'] });
    const outcome = await topUp(history.api, db, { now: () => T0 + DAY });
    expect(outcome.status === 'done' && outcome.run).toMatchObject({ added: 1, known: 0, skipped: 2 });
    expect(await trail(db)).toEqual([[key(ENTROPIA), undefined, 'typed']]);
  });

  it('moves the cursor after each slice, so a top-up stopped in the middle is completed by the next, each visit once', async () => {
    const db = await fresh();
    const history = fakeHistory();
    await manualImport(db, history.api, T0);
    const urls = [ELENCO, ENTROPIA, CALORE, TERMODINAMICA, DISORDINE];
    urls.forEach((url, i) => {
      history.visit(url, { id: i + 1, transition: 'typed', time: T0 + (i + 1) * HOUR });
    });

    // The clock stops the run where the service worker would: after the second slice is
    // written and before it is saved as done.
    const stop = new Error('service worker stopped');
    let calls = 0;
    const stopping = (): number => {
      if (++calls === 3) throw stop;
      return T0 + DAY;
    };
    await expect(topUp(history.api, db, { now: stopping, batchSize: 2 })).rejects.toBe(stop);
    expect(await visits(db)).toHaveLength(4);
    expect(await loadTopUp(db)).toEqual({
      cursor: T0 + 2 * HOUR,
      last: { started: T0 + DAY, at: T0 + DAY, added: 2, known: 0, skipped: 0, complete: false },
    });

    // The overlap reads the four recorded visits again, and finds them there.
    const outcome = await topUp(history.api, db, { now: () => T0 + DAY + HOUR, batchSize: 2 });
    expect(outcome.status === 'done' && outcome.run).toMatchObject({ added: 1, known: 4, complete: true });
    expect(await trail(db)).toEqual(urls.map((url) => [key(url), undefined, 'typed']));
    expect((await visits(db)).filter((visit) => visit.until !== undefined)).toEqual([]);
    expect((await loadTopUp(db)).cursor).toBe(T0 + DAY + HOUR);
  });
});

describe('the cursor', () => {
  it('starts at the first manual import and never moves back', async () => {
    const db = await fresh();
    await markHistoryImported(db, T0 + DAY);
    await markHistoryImported(db, T0);
    expect(await loadTopUp(db)).toEqual({ cursor: T0 + DAY });
  });

  it('is read from whatever is stored, leaving out what is damaged', async () => {
    expect(parseTopUp(undefined)).toEqual({});
    expect(parseTopUp({ cursor: 'yesterday', last: { started: 1 } })).toEqual({});
    const last = { started: 1, at: 2, added: 3, known: 4, skipped: 0, complete: true };
    expect(parseTopUp({ cursor: 5, last, other: true })).toEqual({ cursor: 5, last });
    const db = await fresh();
    await write(db, ['meta'], (tx) => tx.objectStore('meta').put({ name: TOP_UP_META, value: { cursor: Number.NaN } }));
    expect(await loadTopUp(db)).toEqual({});
  });
});
