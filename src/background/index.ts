// The service worker. Every listener is added here, synchronously, on every start: the browser
// stops the worker when idle and wakes it for an event only if a listener for it was added in
// the script's first run.

import { openArchive, read } from '../db/index';
import { migrateV1 } from '../import/v1';
import { startQueue } from './queue';
import { runTopUp, startTopUp } from './topup';
import { startTracking } from './tracking';

startTracking();
startTopUp();
startQueue();

/** Whether the archive holds no page yet. */
async function archiveIsEmpty(): Promise<boolean> {
  const db = await openArchive();
  try {
    return (await read(db, ['pages'], (tx) => tx.objectStore('pages').count())) === 0;
  } finally {
    db.close();
  }
}

/**
 * Imports version 1's `chrome.storage.local`, once, when v2 runs as an update of v1 (BRIEF.md
 * section 7.4). It deletes nothing there. A failure is logged and leaves it to run again whole.
 */
async function migrateFromV1(): Promise<void> {
  const db = await openArchive();
  try {
    await migrateV1({ get: (keys) => chrome.storage.local.get(keys) }, db);
  } finally {
    db.close();
  }
}

// On an update from v1, its data comes in first. Then, on first run, the dashboard opens on
// Import: Chrome's history is the quickest way to an archive worth looking at (PLAN.md task 2.4).
// An extension loaded with --load-extension is "installed" again at every browser start, so an
// archive that already holds pages means it is not the first. An install or an update is also a
// start for the top-up, which does nothing before the owner's first import of Chrome's history.
chrome.runtime.onInstalled.addListener((details) => {
  void (async () => {
    try {
      await migrateFromV1();
    } catch (error) {
      console.error('WikiTrace: importing version 1 data failed', error);
    }
    void runTopUp();
    if (details.reason !== 'install') return;
    // An archive that cannot be opened is reported by the dashboard when the owner opens it.
    if (await archiveIsEmpty().catch(() => false)) void chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html#/import') });
  })();
});

chrome.action.onClicked.addListener(() => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
});
