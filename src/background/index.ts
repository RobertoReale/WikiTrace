// The service worker. Every listener is added here, synchronously, on every start: the browser
// stops the worker when idle and wakes it for an event only if a listener for it was added in
// the script's first run.

import { openArchive, read } from '../db/index';
import { startTracking } from './tracking';

startTracking();

/** Whether the archive holds no page yet. */
async function archiveIsEmpty(): Promise<boolean> {
  const db = await openArchive();
  try {
    return (await read(db, ['pages'], (tx) => tx.objectStore('pages').count())) === 0;
  } finally {
    db.close();
  }
}

// On first run the dashboard opens on Import: Chrome's history is the quickest way to an archive
// worth looking at (PLAN.md task 2.4). An extension loaded with --load-extension is "installed"
// again at every browser start, so an archive that already holds pages means it is not the first.
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason !== 'install') return;
  archiveIsEmpty().then(
    (empty) => {
      if (empty) void chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html#/import') });
    },
    // An archive that cannot be opened is reported by the dashboard when the owner opens it.
    () => undefined,
  );
});

chrome.action.onClicked.addListener(() => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
});
