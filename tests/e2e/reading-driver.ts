// Bundled by reading.spec.ts and run in an extension page: reads what the popup, live tracking and
// the Reading list wrote, with the extension's own code, finds the tab showing an address, pauses
// a site, and writes entries as an earlier session would have left them. Not part of the
// extension's build, which carries no test hook.

import type { ReadingEntry } from '../../src/core/types';
import { openArchive, read, write, type ArchiveDb } from '../../src/db/index';
import { pauseSite } from '../../src/db/settings';

export interface ReadingDriver {
  reading(): Promise<ReadingEntry[]>;
  /** The page of every visit, oldest first. */
  visits(): Promise<string[]>;
  /** The id of the one tab showing `url`. */
  tabOf(url: string): Promise<number>;
  pauseSite(site: string, paused: boolean): Promise<void>;
  /** Writes entries straight into the reading list. */
  seed(entries: ReadingEntry[]): Promise<void>;
}

async function withArchive<T>(run: (db: ArchiveDb) => Promise<T>): Promise<T> {
  const db = await openArchive();
  try {
    return await run(db);
  } finally {
    db.close();
  }
}

const driver: ReadingDriver = {
  reading: () => withArchive((db) => read(db, ['reading'], (tx) => tx.objectStore('reading').getAll())),
  visits: () => withArchive(async (db) => (await read(db, ['visits'], (tx) => tx.objectStore('visits').index('time').getAll())).map((visit) => visit.page)),
  tabOf: async (url) => {
    const tabs = (await chrome.tabs.query({})).filter((tab) => tab.url === url);
    const [tab] = tabs;
    if (tabs.length !== 1 || tab?.id === undefined) throw new Error(`${String(tabs.length)} tabs show ${url}`);
    return tab.id;
  },
  pauseSite: async (site, paused) => {
    await withArchive((db) => pauseSite(db, site, paused));
  },
  seed: (entries) =>
    withArchive((db) =>
      write(db, ['reading'], async (tx) => {
        for (const entry of entries) await tx.objectStore('reading').put(entry);
      }),
    ),
};

(globalThis as unknown as { readingDriver: ReadingDriver }).readingDriver = driver;
