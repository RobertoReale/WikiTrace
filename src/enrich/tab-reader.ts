// The content script on Treccani and Il Post pages (`content_scripts` in the manifest). It does
// nothing until the service worker asks, then answers with the tab's address and what the page
// says about itself, as text. It never changes the page.

import { isReadPage, type TabPage } from './tab-page';

chrome.runtime.onMessage.addListener((message: unknown, _sender, reply: (answer: TabPage) => void) => {
  if (!isReadPage(message)) return;
  const data = document.querySelector('script#__NEXT_DATA__');
  const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content');
  reply({ url: location.href, nextData: data?.textContent ?? null, title: ogTitle ?? document.title });
});
