// Reading a Treccani or Il Post page from a tab where it is open, instead of fetching it again
// (BRIEF.md section 8). The content script `tab-reader.ts` answers with the tab's address and
// what the page says about itself; the step (`site-page.ts`) then checks that the data belongs
// to that address, since a page that navigated within itself keeps the old `__NEXT_DATA__`.

import { identifyPage } from '../core/keys';
import { isTabPage, READ_PAGE, READER_MATCHES, type TabPage } from './tab-page';

/** How long a tab may take to answer; a frozen or busy tab is then left for a fetch. */
const ANSWER_TIMEOUT = 2_000;

function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      resolve(undefined);
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/**
 * The page of `key` as an open tab shows it, from the first tab on it whose reader answers;
 * undefined when no tab is open on it or none answers. A tab opened before the extension was
 * loaded has no reader, and simply does not answer.
 */
export async function readTab(key: string): Promise<TabPage | undefined> {
  const tabs = await chrome.tabs.query({ url: [...READER_MATCHES] });
  for (const tab of tabs) {
    if (tab.id === undefined || identifyPage(tab.url)?.key !== key) continue;
    try {
      const answer: unknown = await within(chrome.tabs.sendMessage(tab.id, { type: READ_PAGE }, { frameId: 0 }), ANSWER_TIMEOUT);
      if (isTabPage(answer)) return answer;
    } catch {
      // No reader in that tab, or it went away: another tab, or a fetch, will do.
    }
  }
  return undefined;
}
