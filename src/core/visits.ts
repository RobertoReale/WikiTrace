// The one way in (BRIEF.md sections 4 and 5): what a batch of visits, from live tracking or from
// any importer, changes in the archive. Pure: `src/db/record.ts` reads what the batch needs,
// asks this module for the writes, and applies them in one transaction.
//
// The rules, each chosen so that the same batch twice changes nothing and any split or order of
// batches gives the same archive:
// - reports of one page less than 2 s apart, in a chain, are one visit, which keeps the span of
//   its reports (`time` to `until`): a later report then joins it exactly as it would have joined
//   the reports themselves;
// - the report that knows its `from` wins, then the more direct source, then the more precise
//   `how`; `from` naming the page itself is dropped;
// - a report older than the removal of its page is skipped;
// - keys are resolved through `aliases`, so a redirect and its target are one page;
// - the page's own title beats one read from its address, and of two own titles the one that
//   sorts first wins (a title with a site suffix loses to the same title without it);
// - `visitCount`, `firstVisit` and `lastVisit` are derived from the page's visits.

import { identifyKey, identifyPage, type PageIdentity } from './keys';
import type { CustomSite } from './sites';
import type { Page, Visit, VisitHow, VisitSource } from './types';

/** Reports of one page at most this far apart (ms) are one visit. */
export const DUPLICATE_WINDOW = 2000;

/** One visit as live tracking or an importer reports it. */
export interface VisitInput {
  /** The address visited, in any of its forms. */
  url: string;
  /** Milliseconds since 1970. */
  time: number;
  /** The page's own title, when the source knows it. */
  title?: string;
  /** The address of the page the visit came from, when known. */
  fromUrl?: string;
  how: VisitHow;
  source: VisitSource;
}

/** What a batch did, report by report; the four add up to the batch's length. */
export interface RecordCounts {
  /** Reports that became a new visit. */
  added: number;
  /** Reports of a visit already in the archive, or repeated in the batch. */
  known: number;
  /** Reports older than the removal of their page. */
  skipped: number;
  /** Reports that name no page of a tracked site, or have no valid time, `how` or `source`. */
  invalid: number;
}

/** One report, its addresses turned into keys, before aliases. */
export interface Report {
  identity: PageIdentity;
  time: number;
  title?: string;
  /** The key of the page it came from. */
  from?: string;
  how: VisitHow;
  source: VisitSource;
}

export interface IdentifiedBatch {
  reports: Report[];
  invalid: number;
}

const HOW_RANK: Record<VisitHow, number> = { link: 0, newtab: 1, typed: 2, other: 3 };
// Live tracking sees the navigation itself; the others learn of it later, and less precisely.
const SOURCE_RANK: Record<VisitSource, number> = { live: 0, history: 1, takeout: 2, v1: 3, manual: 4 };

function isHow(value: unknown): value is VisitHow {
  return typeof value === 'string' && Object.hasOwn(HOW_RANK, value);
}

function isSource(value: unknown): value is VisitSource {
  return typeof value === 'string' && Object.hasOwn(SOURCE_RANK, value);
}

/**
 * The visit count to show for a page: its visits, or version 1's count when that is higher. v1
 * kept only a count, so the visits it saw may be fewer in the archive than it counted.
 */
export function displayedVisits(page: Pick<Page, 'visitCount' | 'v1Visits'>): number {
  return Math.max(page.visitCount, page.v1Visits ?? 0);
}

/** A title as compared and stored: whitespace runs are one space, trimmed; blank is none. */
export function cleanTitle(title: unknown): string | undefined {
  if (typeof title !== 'string') return undefined;
  const clean = title.replace(/\s+/gu, ' ').trim();
  return clean === '' ? undefined : clean;
}

/**
 * Turns inputs into reports. Inputs come from files and from the browser, so each field is
 * checked: an input that names no tracked page, or whose time, `how` or `source` is not valid,
 * is counted and left out. A `fromUrl` that names no tracked page is dropped, not fatal.
 */
export function identifyVisits(inputs: readonly VisitInput[], custom: readonly CustomSite[] = []): IdentifiedBatch {
  const reports: Report[] = [];
  let invalid = 0;
  for (const input of inputs as readonly Partial<VisitInput>[]) {
    const identity = identifyPage(input.url, custom);
    const { time, how, source } = input;
    if (identity === null || typeof time !== 'number' || !Number.isFinite(time) || time < 0 || !isHow(how) || !isSource(source)) {
      invalid++;
      continue;
    }
    const report: Report = { identity, time, how, source };
    const title = cleanTitle(input.title);
    if (title !== undefined) report.title = title;
    const from = input.fromUrl === undefined ? null : identifyPage(input.fromUrl, custom);
    if (from) report.from = from.key;
    reports.push(report);
  }
  return { reports, invalid };
}

/** Follows `aliases` from `key` to the key it resolves to; a cycle stops where it closes. */
export function resolveKey(key: string, aliases: ReadonlyMap<string, string>): string {
  let current = key;
  const seen = new Set<string>();
  for (;;) {
    const next = aliases.get(current);
    if (next === undefined || seen.has(next)) return current;
    seen.add(current);
    current = next;
  }
}

// ---------------------------------------------------------------------------------------------
// One page

/** A report of a visit to one page, its keys resolved. Stored visits have an `id`. */
export interface Observation {
  time: number;
  /** The latest report this one stands for; absent when it is `time`. */
  until?: number;
  from?: string;
  how: VisitHow;
  source: VisitSource;
  /** A visit's id: kept by the visit it ends up in, when that visit is new. */
  id?: number;
}

/** A title offered for a page, with the title its own address would give it. */
export interface TitleCandidate {
  title: string;
  address: string;
}

export interface PageMerge {
  key: string;
  /** The page as its own address shows it: creates the page, and says which title is read from the address. */
  identity: PageIdentity;
  /** The page as the archive holds it now. */
  stored: Page | undefined;
  /** Every visit of the page the archive holds now. */
  storedVisits: readonly Visit[];
  incoming: readonly Observation[];
  /** Addresses the page was reached at. */
  urls: readonly string[];
  titles: readonly TitleCandidate[];
}

export interface PageResult {
  /** The page after the merge; undefined when it has no visit and did not exist. */
  page: Page | undefined;
  /** Visits to write: new ones without an id, changed ones with theirs. */
  put: Visit[];
  /** Ids of stored visits now part of another one. */
  deleted: number[];
  /** Incoming observations that became a new visit, and those that joined one. */
  added: number;
  known: number;
}

interface Item extends Observation {
  end: number;
  stored: boolean;
}

/** Negative when `a` wins over `b` as the visit that stands for both. */
function compareReports(a: Observation, b: Observation): number {
  if ((a.from === undefined) !== (b.from === undefined)) return a.from === undefined ? 1 : -1;
  return (
    SOURCE_RANK[a.source] - SOURCE_RANK[b.source] ||
    HOW_RANK[a.how] - HOW_RANK[b.how] ||
    compareText(a.from ?? '', b.from ?? '')
  );
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function sameVisit(a: Visit, b: Visit): boolean {
  return (
    a.page === b.page &&
    a.time === b.time &&
    a.until === b.until &&
    a.from === b.from &&
    a.how === b.how &&
    a.source === b.source
  );
}

export function samePage(a: Page | undefined, b: Page | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((name) => (a as unknown as Record<string, unknown>)[name] === (b as unknown as Record<string, unknown>)[name]);
}

/** Groups items whose spans are at most `DUPLICATE_WINDOW` apart, in chains. */
function chains(items: Item[]): Item[][] {
  const sorted = [...items].sort((a, b) => a.time - b.time || a.end - b.end);
  const groups: Item[][] = [];
  let group: Item[] = [];
  let end = -Infinity;
  for (const item of sorted) {
    if (group.length > 0 && item.time - end <= DUPLICATE_WINDOW) {
      group.push(item);
      end = Math.max(end, item.end);
    } else {
      group = [item];
      groups.push(group);
      end = item.end;
    }
  }
  return groups;
}

function minimum(values: readonly number[]): number | undefined {
  return values.length === 0 ? undefined : Math.min(...values);
}

function idsOf(items: readonly Observation[]): number[] {
  return items.flatMap((item) => (item.id === undefined ? [] : [item.id]));
}

/** Merges observations into one page's visits, and derives the page from the result. */
export function mergePage(merge: PageMerge): PageResult {
  const { key, identity, stored } = merge;
  const items: Item[] = [
    ...merge.storedVisits.map((visit): Item => ({ ...visit, end: visit.until ?? visit.time, stored: true })),
    ...merge.incoming.map((observation): Item => ({ ...observation, end: observation.until ?? observation.time, stored: false })),
  ];

  const put: Visit[] = [];
  const deleted: number[] = [];
  const visits: Visit[] = [];
  let added = 0;
  let known = 0;
  for (const group of chains(items)) {
    const storedMembers = group.filter((item) => item.stored);
    const incoming = group.length - storedMembers.length;
    const winner = group.reduce((best, item) => (compareReports(item, best) < 0 ? item : best));
    const end = Math.max(...group.map((item) => item.end));
    const visit: Visit = { page: key, time: group[0]?.time ?? winner.time, how: winner.how, source: winner.source };
    if (end > visit.time) visit.until = end;
    if (winner.from !== undefined) visit.from = winner.from;

    const keptId = minimum(idsOf(storedMembers));
    if (keptId === undefined) {
      added += incoming > 0 ? 1 : 0;
      known += Math.max(0, incoming - 1);
      const reused = minimum(idsOf(group));
      if (reused !== undefined) visit.id = reused;
      put.push(visit);
    } else {
      known += incoming;
      visit.id = keptId;
      const before = merge.storedVisits.find((v) => v.id === keptId);
      if (!before || !sameVisit(before, visit)) put.push(visit);
      for (const item of storedMembers) if (item.id !== undefined && item.id !== keptId) deleted.push(item.id);
    }
    visits.push(visit);
  }

  if (visits.length === 0) return { page: stored, put, deleted, added, known };

  const page: Page = stored
    ? { ...stored }
    : { key, site: identity.site, kind: identity.kind, url: identity.url, title: identity.title, firstVisit: 0, lastVisit: 0, visitCount: 0 };
  if (!stored && identity.lang !== undefined) page.lang = identity.lang;

  // Every address opens the page; the one that sorts first is kept, whatever the order they came in.
  const urls = [...merge.urls];
  if (stored) urls.push(stored.url);
  page.url = urls.reduce((best, url) => (compareText(url, best) < 0 ? url : best), urls[0] ?? identity.url);

  // A title is the page's own unless its address would give it: then it says nothing new.
  const address = identity.title;
  const own = merge.titles.filter((c) => c.title !== address && c.title !== c.address).map((c) => c.title);
  if (stored && stored.title !== address) own.push(stored.title);
  page.title = own.length === 0 ? address : own.reduce((best, title) => (compareText(title, best) < 0 ? title : best));

  const times = visits.map((visit) => visit.time);
  page.firstVisit = Math.min(...times);
  page.lastVisit = Math.max(...times);
  page.visitCount = visits.length;
  return { page, put, deleted, added, known };
}

// ---------------------------------------------------------------------------------------------
// A batch

/** What the archive holds for the pages a batch touches. */
export interface ArchiveSlice {
  /** Alias records, by alias key, for every key the batch names and the keys they lead to. */
  aliases: ReadonlyMap<string, string>;
  pages: ReadonlyMap<string, Page>;
  /** Every visit of each page, by page key. */
  visits: ReadonlyMap<string, readonly Visit[]>;
  /** When each removed page was removed, by key. */
  removed: ReadonlyMap<string, number>;
}

/** The writes that apply a batch. */
export interface VisitPlan {
  pages: Page[];
  /** New visits have no id; changed ones keep theirs. */
  put: Visit[];
  deleted: number[];
  counts: RecordCounts;
}

/** Every key whose alias record the batch needs: the pages visited and the pages visited from. */
export function keysNamed(batch: IdentifiedBatch): string[] {
  const keys = new Set<string>();
  for (const report of batch.reports) {
    keys.add(report.identity.key);
    if (report.from !== undefined) keys.add(report.from);
  }
  return [...keys];
}

/**
 * Resolves keys through aliases, remembering each answer. An alias is followed only to a key
 * that an address gives back, so that its page always has an address to open and a title to
 * fall back on; one that does not (a custom site no longer registered) leaves the key as it is.
 */
export class Resolver {
  private readonly identities = new Map<string, PageIdentity | null>();

  constructor(
    private readonly aliases: ReadonlyMap<string, string>,
    private readonly custom: readonly CustomSite[] = [],
  ) {}

  /** The page `identity` is a visit of: itself, or the page its key is an alias of. */
  identity(identity: PageIdentity): PageIdentity {
    const key = resolveKey(identity.key, this.aliases);
    return key === identity.key ? identity : (this.target(key) ?? identity);
  }

  /** The key `key` stands for. */
  key(key: string): string {
    const resolved = resolveKey(key, this.aliases);
    return resolved === key || this.target(resolved) === null ? key : resolved;
  }

  private target(key: string): PageIdentity | null {
    let identity = this.identities.get(key);
    if (identity === undefined) {
      identity = identifyKey(key, this.custom);
      this.identities.set(key, identity);
    }
    return identity;
  }
}

/** The writes for a batch, given what the archive holds for it. */
export function planVisits(batch: IdentifiedBatch, slice: ArchiveSlice, custom: readonly CustomSite[] = []): VisitPlan {
  const counts: RecordCounts = { added: 0, known: 0, skipped: 0, invalid: batch.invalid };
  const byPage = new Map<string, { identity: PageIdentity; reports: Observation[]; urls: string[]; titles: TitleCandidate[] }>();
  const resolver = new Resolver(slice.aliases, custom);

  for (const report of batch.reports) {
    const named = report.identity.key;
    const identity = resolver.identity(report.identity);
    const key = identity.key;
    const removedAt = Math.max(slice.removed.get(named) ?? -Infinity, slice.removed.get(key) ?? -Infinity);
    if (report.time <= removedAt) {
      counts.skipped++;
      continue;
    }
    let entry = byPage.get(key);
    if (!entry) {
      entry = { identity, reports: [], urls: [], titles: [] };
      byPage.set(key, entry);
    }
    const observation: Observation = { time: report.time, how: report.how, source: report.source };
    const from = report.from === undefined ? undefined : resolver.key(report.from);
    if (from !== undefined && from !== key) observation.from = from;
    entry.reports.push(observation);
    entry.urls.push(key === named ? report.identity.url : identity.url);
    if (report.title !== undefined) entry.titles.push({ title: report.title, address: report.identity.title });
  }

  const plan: VisitPlan = { pages: [], put: [], deleted: [], counts };
  for (const [key, entry] of byPage) {
    const stored = slice.pages.get(key);
    const result = mergePage({
      key,
      identity: entry.identity,
      stored,
      storedVisits: slice.visits.get(key) ?? [],
      incoming: entry.reports,
      urls: entry.urls,
      titles: entry.titles,
    });
    counts.added += result.added;
    counts.known += result.known;
    plan.put.push(...result.put);
    plan.deleted.push(...result.deleted);
    if (result.page && !samePage(stored, result.page)) plan.pages.push(result.page);
  }
  return plan;
}
