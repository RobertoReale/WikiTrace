// Bundled by library.spec.ts and run in the dashboard page: stores a synthetic archive with
// graph-fill.ts, fills Chrome's history through `chrome.history.addUrl`, and reads pages back
// from the archive. The Library and the Import tab are driven through the page, by keys and
// clicks. Not part of the extension's build.

import './graph-fill';
import { openArchive, read } from '../../src/db/index';
import { saveSettings } from '../../src/db/settings';

export interface LibraryDriver {
  /** Turns online lookups off, so that pages added on the bench are not looked up. */
  lookupsOff(): Promise<void>;
  /** Adds one visit, now, to each address. */
  addToHistory(urls: string[]): Promise<void>;
  /** Whether history has a visit for every one of `urls`. */
  historyHas(urls: string[]): Promise<boolean>;
  /** A page of the archive, or null. */
  page(key: string): Promise<{ visitCount: number; lastVisit: number } | null>;
  /** When the owner removed the page, or null. */
  removedAt(key: string): Promise<number | null>;
  /** The owner's topic for the page, or null. */
  override(key: string): Promise<string | null>;
}

async function withDb<T>(fn: (db: Awaited<ReturnType<typeof openArchive>>) => Promise<T>): Promise<T> {
  const db = await openArchive();
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

const driver: LibraryDriver = {
  lookupsOff: () => withDb(async (db) => { await saveSettings(db, { lookups: false }); }),
  addToHistory: async (urls) => {
    await Promise.all(urls.map((url) => chrome.history.addUrl({ url })));
  },
  historyHas: async (urls) => {
    const visits = await Promise.all(urls.map((url) => chrome.history.getVisits({ url })));
    return visits.every((list) => list.length > 0);
  },
  page: (key) =>
    withDb(async (db) => {
      const page = await read(db, ['pages'], (tx) => tx.objectStore('pages').get(key));
      return page ? { visitCount: page.visitCount, lastVisit: page.lastVisit } : null;
    }),
  removedAt: (key) => withDb(async (db) => (await read(db, ['removed'], (tx) => tx.objectStore('removed').get(key)))?.at ?? null),
  override: (key) => withDb(async (db) => (await read(db, ['overrides'], (tx) => tx.objectStore('overrides').get(key)))?.topic ?? null),
};

(globalThis as unknown as { libraryDriver: LibraryDriver }).libraryDriver = driver;
