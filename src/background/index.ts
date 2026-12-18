// The service worker. Every listener is added here, synchronously, on every start: the browser
// stops the worker when idle and wakes it for an event only if a listener for it was added in
// the script's first run.

import { startTracking } from './tracking';

startTracking();

chrome.action.onClicked.addListener(() => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
});
