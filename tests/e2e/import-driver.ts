// Bundled by import.spec.ts and run in the dashboard page next to the Import tab: fills Chrome's
// history through `chrome.history.addUrl`, waits for it to be readable, and audits the archive with
// the extension's own code. The import itself is driven through the page, by clicks. Not part of
// the extension's build, which carries no test hook.

import './archive-reader';
import { openArchive, read } from '../../src/db/index';

export interface Audit {
  pages: number;
  visits: number;
  /** Every way the archive contradicts itself, in words; empty when it is consistent. */
  problems: string[];
}

export interface ImportDriver {
  /** Adds one visit, now, to each address. */
  addToHistory(urls: string[]): Promise<void>;
  /** How many addresses history holds. */
  historySize(): Promise<number>;
  /** Whether history has a visit for every one of `urls`. */
  historyHas(urls: string[]): Promise<boolean>;
  audit(): Promise<Audit>;
}

/** `addUrl` calls in flight at once. */
const GROUP = 250;

async function addToHistory(urls: string[]): Promise<void> {
  for (let start = 0; start < urls.length; start += GROUP) {
    await Promise.all(urls.slice(start, start + GROUP).map((url) => chrome.history.addUrl({ url })));
  }
}

async function historySize(): Promise<number> {
  return (await chrome.history.search({ text: '', startTime: 0, maxResults: 0 })).length;
}

async function historyHas(urls: string[]): Promise<boolean> {
  const visits = await Promise.all(urls.map((url) => chrome.history.getVisits({ url })));
  return visits.every((list) => list.length > 0);
}

/** Each page's derived fields agree with its visits, and every visit and origin names a page. */
async function audit(): Promise<Audit> {
  const db = await openArchive();
  try {
    const [pages, visits] = await read(db, ['pages', 'visits'], (tx) =>
      Promise.all([tx.objectStore('pages').getAll(), tx.objectStore('visits').getAll()]),
    );
    const problems: string[] = [];
    const byPage = new Map<string, number[]>();
    for (const visit of visits) {
      const times = byPage.get(visit.page) ?? [];
      times.push(visit.time);
      byPage.set(visit.page, times);
    }
    const keys = new Set(pages.map((page) => page.key));
    for (const page of pages) {
      const times = byPage.get(page.key) ?? [];
      if (times.length !== page.visitCount) problems.push(`${page.key} counts ${String(page.visitCount)} visits and has ${String(times.length)}`);
      if (times.length > 0 && (Math.min(...times) !== page.firstVisit || Math.max(...times) !== page.lastVisit)) {
        problems.push(`${page.key}'s first and last visit disagree with its visits`);
      }
    }
    for (const visit of visits) {
      if (!keys.has(visit.page)) problems.push(`a visit of ${visit.page}, which is no page`);
      if (visit.from !== undefined && !keys.has(visit.from)) problems.push(`a visit of ${visit.page} from ${visit.from}, which is no page`);
    }
    return { pages: pages.length, visits: visits.length, problems };
  } finally {
    db.close();
  }
}

(globalThis as unknown as { importDriver: ImportDriver }).importDriver = { addToHistory, historySize, historyHas, audit };
