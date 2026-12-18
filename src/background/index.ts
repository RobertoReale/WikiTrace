// The service worker. For now it only opens the dashboard when the toolbar button is clicked.

chrome.action.onClicked.addListener(() => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
});
