// The Import page's steps (src/ui/import/flow.ts) on a fake `chrome.history` and fake-indexeddb:
// scan, the preview and its choice of sites, the import with progress, Cancel, and the report.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { openArchive, read, type ArchiveDb } from '../../src/db/index';
import { recordVisits } from '../../src/db/record';
import type { HistoryApi, HistoryVisit } from '../../src/import/history';
import type { TakeoutReading } from '../../src/import/takeout';
import { readTakeoutFile } from '../../src/import/takeout-reader';
import { loadTopUp } from '../../src/import/topup';
import { canImport, createImportFlow, isTakeout, isV1 } from '../../src/ui/import/flow';

let counter = 0;
const open: ArchiveDb[] = [];

async function fresh(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `import-flow-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

const T0 = Date.UTC(2026, 9, 1, 9, 0, 0);
const MINUTE = 60_000;

const WIKI = ['Entropia', 'Calore', 'Termodinamica'].map((title) => `https://it.wikipedia.org/wiki/${title}`);
const TRECCANI = 'https://www.treccani.it/enciclopedia/entropia/';
const ILPOST = 'https://www.ilpost.it/2026/09/30/una-notizia-di-prova/';

/** Each address typed once, a minute apart, in this order. */
function fakeHistory(urls: readonly string[], options: { gate?: Promise<void> } = {}): HistoryApi {
  return {
    async search() {
      await options.gate;
      return urls.map((url) => ({ url }));
    },
    getVisits({ url }) {
      const at = urls.indexOf(url);
      const visit: HistoryVisit = { visitId: String(at + 1), referringVisitId: '0', transition: 'typed', visitTime: T0 + at * MINUTE, isLocal: true };
      return Promise.resolve(at === -1 ? [] : [visit]);
    },
  };
}

async function pageKeys(db: ArchiveDb): Promise<string[]> {
  return (await read(db, ['pages'], (tx) => tx.objectStore('pages').getAllKeys())).sort();
}

describe('the import flow', () => {
  it('scans into a preview where the sites with something new are chosen, writing nothing', async () => {
    const db = await fresh();
    await recordVisits(db, [{ url: ILPOST, time: T0 + 4 * MINUTE, how: 'typed', source: 'live' }]);
    const flow = createImportFlow({ history: () => fakeHistory([...WIKI, TRECCANI, ILPOST]), archive: () => Promise.resolve(db) });
    expect(flow.state.value).toEqual({ step: 'idle' });

    const scanning = flow.startScan();
    expect(flow.state.value).toEqual({ step: 'scanning' });
    await scanning;

    const state = flow.state.value;
    if (state.step !== 'preview') throw new Error(`no preview: ${state.step}`);
    expect(state.scan.sites.map((s) => [s.site, s.pages, s.visits, s.added, s.known])).toEqual([
      ['wikipedia', 3, 3, 3, 0],
      ['treccani', 1, 1, 1, 0],
      ['ilpost', 1, 1, 0, 1],
    ]);
    // Il Post has nothing new.
    expect(state.chosen).toEqual(['wikipedia', 'treccani']);
    expect(await pageKeys(db)).toHaveLength(1);
  });

  it('imports only the sites chosen, keeps them in the preview’s order, and reports progress and the counts', async () => {
    const db = await fresh();
    const flow = createImportFlow({ history: () => fakeHistory([...WIKI, TRECCANI, ILPOST]), archive: () => Promise.resolve(db), batchSize: 2 });
    await flow.startScan();
    flow.choose('wikipedia', false);
    flow.choose('ilpost', true);
    flow.choose('wikipedia', true);
    const chosen = flow.state.value.step === 'preview' ? flow.state.value.chosen : [];
    expect(chosen).toEqual(['wikipedia', 'treccani', 'ilpost']);
    flow.choose('treccani', false);

    const seen: [number, number][] = [];
    const stop = flow.state.subscribe((state) => {
      if (state.step === 'importing') seen.push([state.progress.done, state.progress.total]);
    });
    await flow.startImport();
    stop();

    expect(seen).toEqual([
      [0, 4],
      [2, 4],
      [4, 4],
    ]);
    expect(flow.state.value).toEqual({
      step: 'done',
      report: { added: 4, known: 0, skipped: 0, invalid: 0, cancelled: false },
      chosen: ['wikipedia', 'ilpost'],
      source: 'history',
    });
    expect(await pageKeys(db)).toHaveLength(4);
    expect((await pageKeys(db)).some((key) => key.startsWith('treccani:'))).toBe(false);

    flow.reset();
    expect(flow.state.value).toEqual({ step: 'idle' });
  });

  it('imports nothing when no site is chosen', async () => {
    const db = await fresh();
    const flow = createImportFlow({ history: () => fakeHistory(WIKI), archive: () => Promise.resolve(db) });
    await flow.startScan();
    flow.choose('wikipedia', false);
    await flow.startImport();
    expect(flow.state.value.step).toBe('preview');
    expect(await pageKeys(db)).toEqual([]);
  });

  it('Cancel stops the import after the batch being written, and a second run completes it', async () => {
    const db = await fresh();
    const flow = createImportFlow({ history: () => fakeHistory([...WIKI, TRECCANI, ILPOST]), archive: () => Promise.resolve(db), batchSize: 2 });
    await flow.startScan();
    flow.choose('ilpost', true);
    // Pressed as the first batch's progress shows.
    const stop = flow.state.subscribe((state) => {
      if (state.step === 'importing' && state.progress.done === 2) flow.cancel();
    });
    await flow.startImport();
    stop();

    expect(flow.state.value).toMatchObject({ step: 'done', report: { added: 2, known: 0, cancelled: true } });
    expect(await pageKeys(db)).toHaveLength(2);
    // Only a complete import starts the top-up.
    expect(await loadTopUp(db)).toEqual({});

    flow.reset();
    const before = Date.now();
    await flow.startScan();
    const state = flow.state.value;
    if (state.step !== 'preview') throw new Error(`no preview: ${state.step}`);
    expect(state.scan.readAt).toBeGreaterThanOrEqual(before);
    expect(state.scan.sites.map((s) => [s.site, s.added, s.known])).toEqual([
      ['wikipedia', 1, 2],
      ['treccani', 1, 0],
      ['ilpost', 1, 0],
    ]);
    await flow.startImport();
    expect(flow.state.value).toMatchObject({ step: 'done', report: { added: 3, known: 2, cancelled: false } });
    expect(await pageKeys(db)).toHaveLength(5);
    // The top-up starts from when history was read for this import.
    expect(await loadTopUp(db)).toEqual({ cursor: state.scan.readAt });
  });

  it('Cancel during the scan goes back to the start, and the scan’s late result is dropped', async () => {
    const db = await fresh();
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const flow = createImportFlow({ history: () => fakeHistory(WIKI, { gate }), archive: () => Promise.resolve(db) });
    const scanning = flow.startScan();
    await Promise.resolve();
    flow.cancel();
    expect(flow.state.value).toEqual({ step: 'idle' });
    release();
    await scanning;
    expect(flow.state.value).toEqual({ step: 'idle' });
  });

  it('a failure is shown with its message, and the flow can start again', async () => {
    const flow = createImportFlow({ history: () => fakeHistory(WIKI), archive: () => Promise.reject(new Error('The archive could not be opened')) });
    await flow.startScan();
    expect(flow.state.value).toEqual({ step: 'failed', message: 'The archive could not be opened' });
    flow.reset();
    expect(flow.state.value).toEqual({ step: 'idle' });
  });
});

describe('the import flow with a Takeout file', () => {
  /** A Takeout file of `urls`, typed a minute apart, newest first as Takeout writes them. */
  function takeoutFile(urls: readonly string[], name = 'History.json'): File {
    const entries = urls.map((url, at) => ({ url, title: 'Una pagina', time_usec: (T0 + at * MINUTE) * 1000, page_transition: 'TYPED' })).reverse();
    return new File([JSON.stringify({ 'Browser History': entries })], name, { type: 'application/json' });
  }

  /** Reads in-process, as the worker does, optionally waiting for `gate` first. */
  function inProcess(gate?: Promise<void>): TakeoutReading {
    return async (file, custom, options) => {
      await gate;
      const reading: Parameters<typeof readTakeoutFile>[1] = { custom };
      if (options.onProgress !== undefined) reading.onProgress = options.onProgress;
      return readTakeoutFile(file.stream(), reading);
    };
  }

  it('reads the file into the same preview, imports the chosen sites as takeout, and reports', async () => {
    const db = await fresh();
    const file = takeoutFile([...WIKI, TRECCANI, 'https://www.example.com/']);
    const flow = createImportFlow({ history: () => fakeHistory([]), archive: () => Promise.resolve(db), readTakeout: inProcess() });
    const reading = flow.startTakeout(file);
    expect(flow.state.value).toEqual({ step: 'reading', name: 'History.json', bytes: 0, total: file.size });
    await reading;

    const state = flow.state.value;
    if (state.step !== 'preview' || !isTakeout(state.scan)) throw new Error(`no Takeout preview: ${state.step}`);
    expect(state.scan.sites.map((s) => [s.site, s.pages, s.visits, s.added])).toEqual([
      ['wikipedia', 3, 3, 3],
      ['treccani', 1, 1, 1],
    ]);
    expect([state.scan.file.entries, state.scan.other]).toEqual([5, 1]);
    expect(state.chosen).toEqual(['wikipedia', 'treccani']);
    expect(await pageKeys(db)).toEqual([]);

    flow.choose('treccani', false);
    await flow.startImport();
    expect(flow.state.value).toEqual({
      step: 'done',
      report: { added: 3, known: 0, skipped: 0, invalid: 0, cancelled: false },
      chosen: ['wikipedia'],
      source: 'takeout',
    });
    // A Takeout file ends when it was exported: the top-up waits for an import of Chrome's history.
    expect(await loadTopUp(db)).toEqual({});
    const sources = await read(db, ['visits'], (tx) => tx.objectStore('visits').getAll());
    expect(sources.map((visit) => visit.source)).toEqual(['takeout', 'takeout', 'takeout']);
  });

  it('refuses a file that is not Takeout with its message, and lets the owner choose another', async () => {
    const db = await fresh();
    const flow = createImportFlow({ history: () => fakeHistory([]), archive: () => Promise.resolve(db), readTakeout: inProcess() });
    await flow.startTakeout(new File(['{"Bookmarks": {}}'], 'Bookmarks.json'));
    const state = flow.state.value;
    if (state.step !== 'refused') throw new Error(`not refused: ${state.step}`);
    expect(state.name).toBe('Bookmarks.json');
    expect(state.message).toMatch(/^This file is not Chrome's history from Google Takeout/);
    flow.reset();
    expect(flow.state.value).toEqual({ step: 'idle' });
  });

  it('Cancel while reading goes back to the start and drops the late result; a preview can be left too', async () => {
    const db = await fresh();
    let open = (): void => undefined;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    const flow = createImportFlow({ history: () => fakeHistory([]), archive: () => Promise.resolve(db), readTakeout: inProcess(gate) });
    const reading = flow.startTakeout(takeoutFile(WIKI));
    flow.cancel();
    expect(flow.state.value).toEqual({ step: 'idle' });
    open();
    await reading;
    expect(flow.state.value).toEqual({ step: 'idle' });

    await flow.startTakeout(takeoutFile(WIKI));
    expect(flow.state.value.step).toBe('preview');
    flow.reset();
    expect(flow.state.value).toEqual({ step: 'idle' });
  });
});

describe('the import flow with a WikiTrace 1 file', () => {
  /** A small v1 export: two pages, one already in the archive, a category and a reading-list entry. */
  function v1File(): File {
    const data = {
      pages: [
        { id: 'a', url: WIKI[0], title: 'Entropia', timestamp: T0, parentId: null, userCategory: 'Fisica', visitCount: 3 },
        { id: 'b', url: TRECCANI, title: 'entropia', timestamp: T0 + MINUTE, parentId: 'a', visitCount: 1 },
      ],
      readingList: [{ id: 'r', url: WIKI[2], title: 'Termodinamica', userCategory: 'Da leggere', savedAt: T0 }],
      trackedSites: [],
      customSites: {},
    };
    return new File([JSON.stringify(data)], 'wikitrace-2026-10-01.json');
  }

  it('reads the file into the preview with every site chosen, then imports it all and reports the rest', async () => {
    const db = await fresh();
    await recordVisits(db, [{ url: TRECCANI, time: T0 + MINUTE, how: 'link', source: 'live' }]);
    const flow = createImportFlow({ history: () => fakeHistory([]), archive: () => Promise.resolve(db) });
    await flow.startV1(v1File());

    const state = flow.state.value;
    if (state.step !== 'preview' || !isV1(state.scan)) throw new Error(`no v1 preview: ${state.step}`);
    // Treccani has nothing new, and is chosen all the same: its counts and categories may be.
    expect(state.scan.sites.map((s) => [s.site, s.added, s.known])).toEqual([
      ['wikipedia', 1, 0],
      ['treccani', 0, 1],
    ]);
    expect(state.chosen).toEqual(['wikipedia', 'treccani']);
    expect(await pageKeys(db)).toEqual(['treccani:enciclopedia/entropia']);

    await flow.startImport();
    expect(flow.state.value).toEqual({
      step: 'done',
      report: { added: 1, known: 1, skipped: 0, invalid: 0, cancelled: false, overrides: 1, reading: 1, sites: 0, counts: 2 },
      chosen: ['wikipedia', 'treccani'],
      source: 'v1',
    });
  });

  it('refuses a file that is not v1 with its message, and writes nothing', async () => {
    const db = await fresh();
    const flow = createImportFlow({ history: () => fakeHistory([]), archive: () => Promise.resolve(db) });
    await flow.startV1(new File(['{"Browser History": []}'], 'History.json'));
    const state = flow.state.value;
    if (state.step !== 'refused') throw new Error(`not refused: ${state.step}`);
    expect(state.name).toBe('History.json');
    expect(state.message).toMatch(/Google Takeout/);
    expect(await pageKeys(db)).toEqual([]);
  });

  it('imports a file that holds only a reading list', async () => {
    const db = await fresh();
    const flow = createImportFlow({ history: () => fakeHistory([]), archive: () => Promise.resolve(db) });
    const data = { pages: [], readingList: [{ url: WIKI[1], title: 'Calore', savedAt: T0 }] };
    await flow.startV1(new File([JSON.stringify(data)], 'wikitrace.json'));
    const state = flow.state.value;
    if (state.step !== 'preview') throw new Error(`no preview: ${state.step}`);
    expect([state.scan.sites, canImport(state.scan, state.chosen)]).toEqual([[], true]);
    await flow.startImport();
    expect(flow.state.value).toMatchObject({ step: 'done', report: { added: 0, reading: 1 } });
    expect(await read(db, ['reading'], (tx) => tx.objectStore('reading').count())).toBe(1);
  });
});
