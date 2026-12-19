// What the `treccani` and `ilpost` steps share (BRIEF.md section 8): one page per job, read from
// a tab where it is open, or else fetched; what it says is read by the site's own reader and
// saved in `facts`, with its title offered to `pages`.
//
// A tab is used only when its `__NEXT_DATA__` was made for the address the tab shows: a Next.js
// page that navigates within itself (`pushState`) keeps the first page's data, which must never
// be stored under the new address.

import { identifyKey, identifyPage } from '../core/keys';
import type { Facts, Job, JobStep, Page, SiteId } from '../core/types';
import { read, write } from '../db/index';
import { nextDataPath, pageSource, parseNextData, squeeze, type PageSource } from './nextdata';
import type { JobOutcome, Step, StepContext } from './steps';
import type { TabPage } from './tab-page';
import { emptyFacts } from './wikipedia';

/** What a site's reader found in a page; every field may be missing from the page. */
export interface SiteReading {
  title?: string;
  work?: string;
  categories: string[];
  tags: string[];
  /** 53-bit hashes of the pages it links to, sorted; left out when the site gives none. */
  linkHashes?: Float64Array;
  /** 53-bit hashes the page's links are matched against, sorted. */
  titleHashes?: Float64Array;
}

export interface SitePage {
  step: JobStep;
  site: SiteId;
  /** The host its pages are read from. */
  host: string;
  version: number;
  /** Whether the step applies to a page of the site. */
  applies(page: Page): boolean;
  /** What the page says, or undefined when it has no data in the structure the reader knows. */
  read(source: PageSource, key: string): SiteReading | undefined;
}

/** Statuses that say the page is not there, which asking again will not change. */
const GONE = new Set([404, 410]);

/**
 * The page as an open tab shows it, when the tab's data was made for this page: the tab still
 * shows the job's page, and the route `__NEXT_DATA__` was rendered for is that page too.
 */
export function sourceFromTab(tab: TabPage, key: string, host: string): PageSource | undefined {
  if (identifyPage(tab.url)?.key !== key) return undefined;
  const data = parseNextData(tab.nextData ?? undefined);
  const path = nextDataPath(data);
  if (path === undefined || identifyPage(`https://${host}${path}`)?.key !== key) return undefined;
  // The browser has decoded it already.
  const title = squeeze(tab.title);
  return title === undefined ? { data } : { data, title };
}

async function fromTab(site: SitePage, key: string, context: StepContext): Promise<SiteReading | undefined> {
  if (context.readTab === undefined) return undefined;
  let tab: TabPage | undefined;
  try {
    tab = await context.readTab(key);
  } catch {
    return undefined;
  }
  const source = tab === undefined ? undefined : sourceFromTab(tab, key, site.host);
  return source === undefined ? undefined : site.read(source, key);
}

/** What `facts` holds after a step read the page, on top of what the other steps saved. */
export function factsOf(stored: Facts | undefined, key: string, reading: SiteReading | undefined, version: number, now: number): Facts {
  const facts: Facts = { ...emptyFacts(key), ...stored, key, fetchedAt: now, version };
  delete facts.title;
  delete facts.work;
  if (reading === undefined) {
    return { ...facts, categories: [], tags: [], linkHashes: new Float64Array(), titleHashes: new Float64Array(), status: 'missing' };
  }
  if (reading.title !== undefined) facts.title = reading.title;
  if (reading.work !== undefined) facts.work = reading.work;
  facts.categories = [...reading.categories];
  facts.tags = [...reading.tags];
  if (reading.linkHashes !== undefined) facts.linkHashes = reading.linkHashes;
  if (reading.titleHashes !== undefined) facts.titleHashes = reading.titleHashes;
  if (facts.status !== 'done') facts.status = 'partial';
  return facts;
}

/**
 * The title a page keeps once its site has named it, by the rule of `recordVisits`
 * (src/core/visits.ts): a title read from the address says nothing, and of the page's own
 * titles the one that sorts first wins, so the order they came in does not matter.
 */
export function titleAfter(page: Page, own: string, address: string): string {
  if (own === address) return page.title;
  const titles = page.title === address ? [own] : [own, page.title];
  return titles.reduce((best, title) => (title < best ? title : best));
}

/** Whether the texts `concept` matches a page by (its title, its tags) may have changed. */
function matchedTextsChanged(before: Facts | undefined, after: Facts): boolean {
  if (before === undefined || before.version === 0 || before.status !== after.status || before.title !== after.title) return true;
  return before.tags.length !== after.tags.length || before.tags.some((tag, i) => tag !== after.tags[i]);
}

/**
 * Saves what was read. `pages` is written only when the title changes: every write to it makes
 * the dashboard count the archive again. A `concept` job that has run is queued again when the
 * title or the tags it matched the page by may have changed (src/enrich/concepts.ts).
 */
async function save(site: SitePage, key: string, address: string, reading: SiteReading | undefined, context: StepContext): Promise<void> {
  const { db } = context;
  const now = context.now();
  await write(db, ['facts', 'jobs'], async (tx) => {
    const store = tx.objectStore('facts');
    const before = await store.get(key);
    const after = factsOf(before, key, reading, site.version, now);
    await store.put(after);
    if (!matchedTextsChanged(before, after)) return;
    const jobs = tx.objectStore('jobs');
    const concept = await jobs.get([key, 'concept']);
    if (concept === undefined || concept.state === 'waiting') return;
    const again: Job = { ...concept, state: 'waiting', attempts: 0, notBefore: 0 };
    delete again.error;
    await jobs.put(again);
  });
  const title = reading?.title;
  if (title === undefined) return;
  const page = await read(db, ['pages'], (tx) => tx.objectStore('pages').get(key));
  if (page === undefined || titleAfter(page, title, address) === page.title) return;
  await write(db, ['pages'], async (tx) => {
    const store = tx.objectStore('pages');
    // Again inside the transaction: a visit may have changed the page since.
    const current = await store.get(key);
    if (current === undefined) return;
    const next = titleAfter(current, title, address);
    if (next !== current.title) await store.put({ ...current, title: next });
  });
}

/** Reads one page, from its tab if one shows it, or else from the site. */
async function readPage(site: SitePage, job: Job, context: StepContext): Promise<JobOutcome> {
  const identity = identifyKey(job.key);
  if (identity?.site !== site.site) return { kind: 'failed', reason: `Not a page of ${site.host}` };
  context.signal.throwIfAborted();
  const inTab = await fromTab(site, job.key, context);
  if (inTab !== undefined) {
    await save(site, job.key, identity.title, inTab, context);
    return { kind: 'done' };
  }
  const result = await context.request({ url: identity.url });
  if (result.kind === 'error') {
    if (result.status !== undefined && GONE.has(result.status)) {
      await save(site, job.key, identity.title, undefined, context);
      return { kind: 'done' };
    }
    // Retried, as `wiki-meta` is: the queue counts it as an attempt.
    throw new Error(result.reason);
  }
  const reading = site.read(pageSource(result.text), job.key);
  if (reading === undefined) return { kind: 'failed', reason: `The page on ${site.host} no longer has the data WikiTrace reads` };
  await save(site, job.key, identity.title, reading, context);
  return { kind: 'done' };
}

/** A step for a site of Next.js pages: one page per run, as each page is one request. */
export function sitePageStep(site: SitePage): Step {
  return {
    step: site.step,
    version: site.version,
    host: (page) => (page.site === site.site && site.applies(page) ? site.host : undefined),
    run: async (jobs, context) => {
      const outcomes = new Map<string, JobOutcome>();
      for (const job of jobs) outcomes.set(job.key, await readPage(site, job, context));
      return outcomes;
    },
  };
}
