// Bundled by popup.spec.ts and run in an extension page: reads what the popup and live tracking
// wrote, with the extension's own code, finds the tab showing an address and reads its badge, and
// prepares the archive as an earlier day would have left it. Not part of the extension's build,
// which carries no test hook.

import type { Settings } from '../../src/core/settings';
import type { CustomSite } from '../../src/core/sites';
import type { Override, ReadingEntry, VisitHow } from '../../src/core/types';
import { openArchive, read, write, type ArchiveDb } from '../../src/db/index';
import { recordVisits } from '../../src/db/record';
import { loadSettings } from '../../src/db/settings';
import { loadCustomSites } from '../../src/db/sites';

export interface DriverVisit {
  page: string;
  from?: string;
  how: VisitHow;
  source: string;
}

export interface PopupDriver {
  /** Every visit, oldest first. */
  visits(): Promise<DriverVisit[]>;
  pages(): Promise<{ key: string; visitCount: number }[]>;
  reading(): Promise<ReadingEntry[]>;
  customSites(): Promise<CustomSite[]>;
  settings(): Promise<Settings>;
  /** Records a visit of `url` at `time`, as adding it by hand in the Library does. */
  recordEarlier(url: string, time: number): Promise<void>;
  /** The owner's topic for a page. */
  override(record: Override): Promise<void>;
  /** The id of the one tab showing `url`. */
  tabOf(url: string): Promise<number>;
  badge(tabId: number): Promise<string>;
}

async function withArchive<T>(run: (db: ArchiveDb) => Promise<T>): Promise<T> {
  const db = await openArchive();
  try {
    return await run(db);
  } finally {
    db.close();
  }
}

const driver: PopupDriver = {
  visits: () =>
    withArchive(async (db) =>
      (await read(db, ['visits'], (tx) => tx.objectStore('visits').index('time').getAll())).map(({ page, from, how, source }) => {
        const visit: DriverVisit = { page, how, source };
        if (from !== undefined) visit.from = from;
        return visit;
      }),
    ),
  pages: () =>
    withArchive(async (db) => (await read(db, ['pages'], (tx) => tx.objectStore('pages').getAll())).map(({ key, visitCount }) => ({ key, visitCount }))),
  reading: () => withArchive((db) => read(db, ['reading'], (tx) => tx.objectStore('reading').getAll())),
  customSites: () => withArchive(loadCustomSites),
  settings: () => withArchive(loadSettings),
  recordEarlier: (url, time) =>
    withArchive(async (db) => {
      const counts = await recordVisits(db, [{ url, time, how: 'typed', source: 'manual' }], { custom: await loadCustomSites(db) });
      if (counts.added !== 1) throw new Error(`the visit to ${url} was not added: ${JSON.stringify(counts)}`);
    }),
  override: (record) =>
    withArchive((db) =>
      write(db, ['overrides'], async (tx) => {
        await tx.objectStore('overrides').put(record);
      }),
    ),
  tabOf: async (url) => {
    const tabs = (await chrome.tabs.query({})).filter((tab) => tab.url === url);
    const [tab] = tabs;
    if (tabs.length !== 1 || tab?.id === undefined) throw new Error(`${String(tabs.length)} tabs show ${url}`);
    return tab.id;
  },
  badge: (tabId) => chrome.action.getBadgeText({ tabId }),
};

(globalThis as unknown as { popupDriver: PopupDriver }).popupDriver = driver;
