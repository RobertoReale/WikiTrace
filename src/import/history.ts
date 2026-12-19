// Chrome's history (BRIEF.md sections 3 and 7.2): the pages of the tracked sites the browser
// remembers, about 90 days of them, as visits. `scan` reads the history and says, site by site,
// what an import would do, without writing; `run` records the sites the owner chose, in batches,
// through `recordVisits`, so a closed tab leaves a valid archive and running again completes it.
//
// What history says of a visit, measured in Chromium (docs/decisions.md, 2.3):
// - `referringVisitId` is the visit that loaded the document the link was followed in; "0" for
//   an address typed and for a link opened in a new tab;
// - a step back or forward adds a visit with the transition and the referrer of the entry it
//   returns to; when the document comes back from the back-forward cache, links followed in it
//   still refer to the visit that first loaded it;
// - an in-page change of address (a section jump, a pushState, MediaWiki fixing the address after
//   a redirect) adds a visit whose referrer is the one of its document's load, not the page the
//   tab showed.
//
// Hence the rules, which leave out what live tracking leaves out (BRIEF.md section 7.1), so that
// importing visits live tracking already saw adds nothing:
// - subframe and reload visits are skipped;
// - a visit is skipped when an earlier visit of the same page has the same referrer: a step back or
//   forward, or an in-page change that keeps the page, such as a section jump;
// - an address with a section and the referrer "0" is skipped when an earlier visit of its page has
//   "0" too: a section jump in a page typed or opened in a new tab. "0" alone proves nothing, since
//   every page typed or opened in a new tab has it;
// - a visit comes from the page the tab showed before it: the referrer's page, unless a visit
//   sharing that referrer is later than the referrer's page's latest visit, which makes it an
//   in-page change of address from that visit's page. A step back to the referrer's page is a
//   visit of it, so a link followed after it comes from there. The first in-page change, less than
//   2 s after the load, is the address being fixed while the document loads, and comes from where
//   the load came from, as live tracking records it;
// - a visit whose referrer is not in history, or not of a tracked page, has no origin: a search
//   page left and returned to would make its second result look like a link from the first;
// - `from` is set only when the visit it came from belongs to a page the import records. The map
//   from visit ids to pages holds every visit scanned, skipped ones included: a link followed
//   after a reload refers to the reload's visit.

import { identifyPage, type PageIdentity } from '../core/keys';
import { howOfTransition, pageTitle, siteSwitch } from '../core/navigation';
import { DEFAULT_SITES, type CustomSite } from '../core/sites';
import { DUPLICATE_WINDOW, type RecordCounts, type VisitInput } from '../core/visits';
import type { ArchiveDb } from '../db/index';
import { previewVisits, recordVisits } from '../db/record';

/** An entry of `chrome.history.search`: one address. */
export interface HistoryEntry {
  url?: string | undefined;
  title?: string | undefined;
}

/** A visit as `chrome.history.getVisits` gives it. */
export interface HistoryVisit {
  visitId: string;
  /** The visit the tab showed before; "0" when none. */
  referringVisitId: string;
  transition: string;
  /** Milliseconds since 1970. */
  visitTime?: number | undefined;
  /** False for a visit synced from another device. */
  isLocal: boolean;
}

/** The part of `chrome.history` the import reads. */
export interface HistoryApi {
  search(query: { text: string; startTime: number; maxResults: number }): Promise<HistoryEntry[]>;
  getVisits(details: { url: string }): Promise<HistoryVisit[]>;
}

export interface ScanOptions {
  /** The owner's added sites, whose pages are imported too. */
  custom?: readonly CustomSite[];
  /** Stops the scan, which then rejects with the signal's reason. */
  signal?: AbortSignal;
  /**
   * Only visits from this time on, in milliseconds since 1970, are imported. History is read from
   * `CONTEXT` earlier, so that the visits they came from are known. All of it when absent.
   */
  since?: number;
}

/** What history holds to import, and when it was read. */
export interface Collected {
  /** Oldest first. */
  visits: ScannedVisit[];
  /** The time of the search, in milliseconds since 1970: a visit made later may be missing. */
  readAt: number;
}

/** What history holds for one site, and what importing it now would do. */
export interface SiteSummary {
  /** As `siteSwitch` names it: `wikipedia`, `treccani`, `ilpost` or a custom site's host. */
  site: string;
  pages: number;
  visits: number;
  /** The earliest and the latest visit, in milliseconds since 1970. */
  first: number;
  last: number;
  /** Visits the archive does not have yet. */
  added: number;
  /** Visits already in the archive. */
  known: number;
  /** Visits of pages the owner removed, which the import skips. */
  removed: number;
}

/** A visit to import, before the owner chooses the sites. */
export interface ScannedVisit {
  /** Without `fromUrl`, which depends on the sites chosen. */
  input: VisitInput;
  key: string;
  site: string;
  /** The page the visit came from, and its site. */
  from?: { url: string; site: string };
}

export interface HistoryScan {
  /** One per site with visits to import: the three default sites first, then the owner's by host. */
  sites: SiteSummary[];
  /** Oldest first. */
  visits: readonly ScannedVisit[];
  custom: readonly CustomSite[];
  /** For a scan of Chrome's history, when it was read: where the top-up starts after it. */
  readAt?: number;
}

export interface RunOptions {
  /** The sites to import, as `SiteSummary.site` names them. */
  sites: readonly string[];
  /** Stops the import after the batch being written. */
  signal?: AbortSignal;
  /** Called after each batch. */
  onProgress?(progress: ImportProgress): void;
  /** Visits per transaction. */
  batchSize?: number;
}

export interface ImportProgress {
  /** Visits handled so far, out of `total`. */
  done: number;
  total: number;
  counts: RecordCounts;
}

/** The final report: added, already there, skipped because removed, and whether it was cancelled. */
export interface ImportReport extends RecordCounts {
  cancelled: boolean;
}

/** `getVisits` calls in flight at once (BRIEF.md section 3: 5,003 addresses took 0.24 s). */
const VISITS_GROUP = 50;
/** Visits per transaction when the caller does not say. */
export const BATCH_SIZE = 500;
/**
 * How much history is read before `since`: a visit's origin is a visit history must hold, and a
 * page left open longer than this gives the visits made from it no origin.
 */
export const CONTEXT = 24 * 60 * 60 * 1000;
const NO_VISIT = '0';
const SUBFRAME = new Set(['auto_subframe', 'manual_subframe']);
const RELOAD = 'reload';

/** One visit read from history, with its address. */
interface ReadVisit {
  id: string;
  referrer: string;
  time: number;
  transition: string;
  local: boolean;
  url: string;
  identity: PageIdentity;
  site: string;
  title?: string;
}

/**
 * Reads the whole history, keeps the visits to the tracked sites, and says for each site what
 * importing it would add, find already there, or skip because its page was removed. Writes
 * nothing.
 */
export async function scan(api: HistoryApi, db: ArchiveDb, options: ScanOptions = {}): Promise<HistoryScan> {
  const custom = options.custom ?? [];
  const { visits, readAt } = await collect(api, options);
  return { sites: await summarise(db, visits, custom), visits, custom, readAt };
}

/** Reads history and gives the visits to import, by the rules at the top of this file. Writes nothing. */
export async function collect(api: HistoryApi, options: ScanOptions = {}): Promise<Collected> {
  const custom = options.custom ?? [];
  const { signal, since } = options;
  signal?.throwIfAborted();
  const readAt = Date.now();
  // Without `startTime` only the last 24 hours, without `maxResults` only 100 (BRIEF.md section 3).
  const startTime = since === undefined ? 0 : Math.max(0, since - CONTEXT);
  const entries = await api.search({ text: '', startTime, maxResults: 0 });
  signal?.throwIfAborted();

  const addresses = new Map<string, { identity: PageIdentity; site: string; title?: string }>();
  for (const { url, title } of entries) {
    if (url === undefined || addresses.has(url)) continue;
    const identity = identifyPage(url, custom);
    if (identity === null) continue;
    const address: { identity: PageIdentity; site: string; title?: string } = { identity, site: siteSwitch(identity, url, custom) };
    const own = pageTitle(title, identity, url);
    if (own !== undefined) address.title = own;
    addresses.set(url, address);
  }

  const read: ReadVisit[] = [];
  const urls = [...addresses.keys()];
  for (let start = 0; start < urls.length; start += VISITS_GROUP) {
    const group = urls.slice(start, start + VISITS_GROUP);
    const visits = await Promise.all(group.map((url) => api.getVisits({ url })));
    signal?.throwIfAborted();
    group.forEach((url, i) => {
      const address = addresses.get(url);
      if (address === undefined) return;
      for (const visit of visits[i] ?? []) {
        const time = visit.visitTime;
        if (typeof time !== 'number' || !Number.isFinite(time)) continue;
        const item: ReadVisit = {
          id: visit.visitId,
          referrer: visit.referringVisitId,
          time,
          transition: visit.transition,
          local: visit.isLocal,
          url,
          identity: address.identity,
          site: address.site,
        };
        if (address.title !== undefined) item.title = address.title;
        read.push(item);
      }
    });
  }

  // The rules look at every visit read, those before `since` included: a step back to a page seen
  // the day before is still a step back.
  const visits = toImport(read);
  return { visits: since === undefined ? visits : visits.filter((visit) => visit.input.time >= since), readAt };
}

/**
 * Records the chosen sites' visits, oldest first, in batches of one transaction each. Cancelling
 * stops after the batch being written: what is recorded stays, and running again completes it.
 */
export async function run(db: ArchiveDb, scanned: HistoryScan, options: RunOptions): Promise<ImportReport> {
  const inputs = chosenInputs(scanned.visits, options.sites);
  const size = Math.max(1, options.batchSize ?? BATCH_SIZE);
  const counts: RecordCounts = { added: 0, known: 0, skipped: 0, invalid: 0 };
  for (let done = 0; done < inputs.length; ) {
    if (options.signal?.aborted === true) return { ...counts, cancelled: true };
    const batch = inputs.slice(done, done + size);
    const result = await recordVisits(db, batch, { custom: scanned.custom });
    counts.added += result.added;
    counts.known += result.known;
    counts.skipped += result.skipped;
    counts.invalid += result.invalid;
    done += batch.length;
    options.onProgress?.({ done, total: inputs.length, counts: { ...counts } });
  }
  return { ...counts, cancelled: false };
}

/**
 * What `run` records of the visits for these sites, in the same order: a visit keeps its origin
 * only when the origin's site is chosen too.
 */
export function chosenInputs(visits: readonly ScannedVisit[], sites: readonly string[]): VisitInput[] {
  const chosen = new Set(sites);
  return visits
    .filter((visit) => chosen.has(visit.site))
    .map((visit) => (visit.from !== undefined && chosen.has(visit.from.site) ? { ...visit.input, fromUrl: visit.from.url } : visit.input));
}

/** The visits to import, oldest first, by the rules at the top of this file. */
function toImport(read: readonly ReadVisit[]): ScannedVisit[] {
  const byId = new Map(read.map((visit) => [visit.id, visit]));
  const ordered = [...read].sort(byTime);
  // By device and referrer: the visits that share it, oldest first. A synced visit's referrer is
  // a visit synced from the same device.
  const siblings = new Map<string, ReadVisit[]>();
  // By device and page: the latest visit so far, and whether one had the referrer "0".
  const latest = new Map<string, ReadVisit>();
  const unreferred = new Set<string>();
  const kept: { visit: ReadVisit; from?: ReadVisit | undefined }[] = [];

  for (const visit of ordered) {
    if (SUBFRAME.has(visit.transition)) continue;
    const device = visit.local ? 'local' : 'synced';
    const page = `${device} ${visit.identity.key}`;
    if (visit.referrer === NO_VISIT) {
      const sectionJump = visit.url.includes('#') && unreferred.has(page);
      unreferred.add(page);
      latest.set(page, visit);
      if (!sectionJump && visit.transition !== RELOAD) kept.push({ visit });
      continue;
    }
    const group = `${device} ${visit.referrer}`;
    let earlier = siblings.get(group);
    if (earlier === undefined) {
      earlier = [];
      siblings.set(group, earlier);
    }
    const samePage = earlier.some((other) => other.identity.key === visit.identity.key);
    const referrer = byId.get(visit.referrer);
    const origin = referrer?.local === visit.local ? referrer : undefined;
    let from: ReadVisit | undefined;
    if (origin !== undefined) {
      // The tab showed the latest of: the referrer's page (itself, or a step back to it), and the
      // visits sharing the referrer (the document's in-page changes, or links followed from it).
      const back = latest.get(`${device} ${origin.identity.key}`);
      const atOrigin = Math.max(origin.time, back?.time ?? -Infinity);
      const previous = earlier.at(-1);
      const load = earlier[0];
      const fixingAddress = earlier.length === 1 && load !== undefined && visit.time - load.time < DUPLICATE_WINDOW;
      from = previous !== undefined && previous.time > atOrigin && !fixingAddress ? previous : origin;
    }
    earlier.push(visit);
    latest.set(page, visit);
    if (visit.transition !== RELOAD && !samePage) kept.push({ visit, from });
  }

  const recorded = new Set(kept.map(({ visit }) => visit.identity.key));
  return kept.map(({ visit, from }) => {
    const input: VisitInput = { url: visit.url, time: visit.time, how: howOfTransition(visit.transition), source: 'history' };
    if (visit.title !== undefined) input.title = visit.title;
    const item: ScannedVisit = { input, key: visit.identity.key, site: visit.site };
    if (from !== undefined && from.identity.key !== visit.identity.key && recorded.has(from.identity.key)) {
      item.from = { url: from.url, site: from.site };
    }
    return item;
  });
}

function byTime(a: ReadVisit, b: ReadVisit): number {
  return a.time - b.time || Number(a.id) - Number(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** The preview of `visits`, oldest first, site by site; shared with the Takeout import. */
export async function summarise(db: ArchiveDb, visits: readonly ScannedVisit[], custom: readonly CustomSite[]): Promise<SiteSummary[]> {
  const bySite = new Map<string, ScannedVisit[]>();
  for (const visit of visits) {
    const list = bySite.get(visit.site);
    if (list === undefined) bySite.set(visit.site, [visit]);
    else list.push(visit);
  }
  const summaries: SiteSummary[] = [];
  for (const [site, list] of bySite) {
    const counts = await previewVisits(
      db,
      list.map((visit) => visit.input),
      { custom },
    );
    summaries.push({
      site,
      pages: new Set(list.map((visit) => visit.key)).size,
      visits: list.length,
      // Each list is oldest first, as `visits` is, and never empty.
      first: list[0]?.input.time ?? 0,
      last: list.at(-1)?.input.time ?? 0,
      added: counts.added,
      known: counts.known,
      removed: counts.skipped,
    });
  }
  return summaries.sort((a, b) => siteRank(a.site) - siteRank(b.site) || (a.site < b.site ? -1 : a.site > b.site ? 1 : 0));
}

function siteRank(site: string): number {
  const rank = DEFAULT_SITES.findIndex((known) => known.id === site);
  return rank === -1 ? DEFAULT_SITES.length : rank;
}
