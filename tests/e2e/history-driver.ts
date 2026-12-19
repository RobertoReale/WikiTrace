// Bundled by history.spec.ts and run in an extension page: scans and imports Chrome's history
// with the extension's own code, on the real `chrome.history`, and reads the archive with
// archive-reader.ts. Not part of the extension's build, which carries no test hook.

import './archive-reader';
import { openArchive } from '../../src/db/index';
import { run, scan, type ImportReport, type SiteSummary } from '../../src/import/history';

export interface HistoryDriver {
  /** The preview, site by site. */
  scan(): Promise<SiteSummary[]>;
  /** Scans, then imports every site found. */
  importAll(): Promise<ImportReport>;
}

async function preview(): Promise<SiteSummary[]> {
  const db = await openArchive();
  try {
    return (await scan(chrome.history, db)).sites;
  } finally {
    db.close();
  }
}

async function importAll(): Promise<ImportReport> {
  const db = await openArchive();
  try {
    const scanned = await scan(chrome.history, db);
    return await run(db, scanned, { sites: scanned.sites.map((site) => site.site) });
  } finally {
    db.close();
  }
}

(globalThis as unknown as { historyDriver: HistoryDriver }).historyDriver = { scan: preview, importAll };
