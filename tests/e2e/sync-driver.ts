// Bundled by sync.spec.ts and run in an extension page of each browser: fills the archive through
// the extension's own code, removes a page as the Library does, and reads back the records a sync
// carries and how the last sync went. Not part of the extension's build, which carries no test hook.

import { mergeRecords, noRecords, type Records } from '../../src/core/merge';
import { openArchive, read, type ArchiveDb } from '../../src/db/index';
import { loadRecords, recordVisits, removePage, RECORDS_STORES } from '../../src/db/record';
import { saveSettings } from '../../src/db/settings';
import { loadSyncStatus, type SyncStatus } from '../../src/db/sync';

export interface Visited {
  url: string;
  time: number;
  title?: string;
}

export interface SyncDriver {
  /** Turns online lookups off, so that the queue looks nothing up on the bench, then records the visits. */
  fill(visits: readonly Visited[]): Promise<void>;
  remove(key: string, at: number): Promise<void>;
  /** The records a sync carries, in the merge's canonical form: two browsers that hold the same compare equal. */
  records(): Promise<Records>;
  status(): Promise<SyncStatus>;
}

async function withArchive<T>(run: (db: ArchiveDb) => Promise<T>): Promise<T> {
  const db = await openArchive();
  try {
    return await run(db);
  } finally {
    db.close();
  }
}

const driver: SyncDriver = {
  fill: (visits) =>
    withArchive(async (db) => {
      await saveSettings(db, { lookups: false });
      await recordVisits(
        db,
        visits.map(({ url, time, title }) => ({ url, time, how: 'link', source: 'live', ...(title === undefined ? {} : { title }) })),
      );
    }),
  remove: (key, at) =>
    withArchive(async (db) => {
      await removePage(db, key, at);
    }),
  records: () => withArchive(async (db) => mergeRecords(await read(db, RECORDS_STORES, (tx) => loadRecords(tx)), noRecords())),
  status: () => withArchive((db) => loadSyncStatus(db)),
};

(globalThis as unknown as { syncDriver: SyncDriver }).syncDriver = driver;
