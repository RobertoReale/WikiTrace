// Merging two copies of the owner's records (BRIEF.md section 13): a backup into the archive
// (PLAN.md task 6.5), and another device's archive in sync (task 6.6). Pure: `src/db/record.ts`
// reads the archive, asks this module for the merged records, and writes the difference.
//
// Merging a copy twice changes nothing, and the order of the two copies does not matter: every
// rule below picks by value, never by which copy a record came from.
// - Visits are united under the 2-second rule of `recordVisits` (`mergePage`), so a backup made
//   before some live visits and the archive that has them give each visit once.
// - A removal is kept at its latest time, and a visit no newer than the removal of its page is
//   dropped: a page removed on one side stays removed, and a later visit brings it back.
// - Aliases are united; a key given two targets keeps the one that sorts first, and a chain of
//   aliases that closes on itself loses the alias that sorts first, which becomes a page again.
//   Records filed under an alias move to the page it names, as `mergePages` moves them.
// - An override or a reading-list entry is settled by time, the newest wins: an override by its
//   `at`, an entry by the last thing done to it (saved, marked read, marked unread). A tie is
//   settled by the records' text, so that two different records never depend on the order.
// - The custom sites are united.
//
// Enrichment's `facts` and `jobs` are not the owner's records: they are not merged, and the queue
// looks the pages up again.

import { identifyKey, identifyPage, type PageIdentity } from './keys';
import type { CustomSite } from './sites';
import type { Alias, Override, Page, ReadingEntry, Removed, Visit } from './types';
import { mergePage, Resolver, type Observation, type TitleCandidate } from './visits';

/** The owner's records: what a backup carries and a merge settles. Visits carry no `id`. */
export interface Records {
  pages: Page[];
  visits: Visit[];
  aliases: Alias[];
  overrides: Override[];
  removed: Removed[];
  reading: ReadingEntry[];
  sites: CustomSite[];
}

export function noRecords(): Records {
  return { pages: [], visits: [], aliases: [], overrides: [], removed: [], reading: [], sites: [] };
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A record as text, its fields in order: two records are equal exactly when their texts are. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, field: unknown) =>
    isPlainObject(field) ? Object.fromEntries(Object.entries(field).sort(([a], [b]) => compareText(a, b))) : field,
  );
}

/** Orders records by `time`, then by their text: 0 only for records that are equal. */
function compareRecords<T>(a: T, b: T, time: (record: T) => number): number {
  // Two records without a time are -Infinity apart by NaN: equal in time.
  return time(a) - time(b) || compareText(canonical(a), canonical(b));
}

/** The greater of two records by `time`, then by their text; never depends on which comes first. */
function newer<T>(a: T, b: T, time: (record: T) => number): T {
  return compareRecords(a, b, time) >= 0 ? a : b;
}

// ---------------------------------------------------------------------------------------------
// Sites, aliases, removals

function mergeSites(a: readonly CustomSite[], b: readonly CustomSite[]): CustomSite[] {
  const hosts = new Set([...a, ...b].map((site) => site.host));
  return [...hosts].sort(compareText).map((host) => ({ host }));
}

/**
 * Aliases in alphabetical order each take the first of their targets that does not lead back to
 * them through the aliases taken so far; one with none is a page. The choice depends only on the
 * pairs offered, and offering again pairs already offered, or the result, changes nothing: what
 * makes merging twice the same as once, where dropping an alias of a closed chain would not be
 * (the alias would come back with another of its targets).
 */
function mergeAliases(a: readonly Alias[], b: readonly Alias[]): Alias[] {
  const offered = new Map<string, Set<string>>();
  for (const { alias, key } of [...a, ...b]) {
    if (alias === key) continue;
    let targets = offered.get(alias);
    if (!targets) {
      targets = new Set();
      offered.set(alias, targets);
    }
    targets.add(key);
  }
  const taken = new Map<string, string>();
  const leadsTo = (from: string, to: string): boolean => {
    // `taken` never closes on itself, so the walk ends.
    for (let key: string | undefined = from; key !== undefined; key = taken.get(key)) if (key === to) return true;
    return false;
  };
  for (const alias of [...offered.keys()].sort(compareText)) {
    const targets = [...(offered.get(alias) ?? [])].sort(compareText);
    const target = targets.find((key) => !leadsTo(key, alias));
    if (target !== undefined) taken.set(alias, target);
  }
  return [...taken].sort(([x], [y]) => compareText(x, y)).map(([alias, key]) => ({ alias, key }));
}

function mergeRemoved(a: readonly Removed[], b: readonly Removed[]): Removed[] {
  const at = new Map<string, number>();
  for (const removed of [...a, ...b]) at.set(removed.key, Math.max(at.get(removed.key) ?? -Infinity, removed.at));
  return [...at].sort(([x], [y]) => compareText(x, y)).map(([key, time]) => ({ key, at: time }));
}

// ---------------------------------------------------------------------------------------------
// Pages and visits

interface PageGroup {
  /** The records filed under the key itself, one per copy that has one. */
  own: Page[];
  /** Addresses of those records. */
  urls: string[];
  /** Their titles, and those of the pages filed under an alias of the key. */
  titles: TitleCandidate[];
  /** Version 1's count: in each copy the sum over the key and its aliases (v1 counted each address), then the higher copy's. */
  v1Visits: number;
  observations: Observation[];
}

function observationOf(visit: Visit): Observation {
  const observation: Observation = { time: visit.time, how: visit.how, source: visit.source };
  if (visit.until !== undefined) observation.until = visit.until;
  if (visit.from !== undefined) observation.from = visit.from;
  return observation;
}

function least<T>(values: readonly T[], compare: (a: T, b: T) => number): T | undefined {
  return values.reduce<T | undefined>((best, value) => (best === undefined || compare(value, best) < 0 ? value : best), undefined);
}

/**
 * A page's identity when no address gives its key (a custom site no longer registered): from its
 * own records, each field the least the records give, so that the result's own record, merged
 * again with them, gives the same.
 */
function identityOfRecords(key: string, own: readonly Page[]): PageIdentity | null {
  const site = least(own.map((page) => page.site), compareText);
  const url = least(own.map((page) => page.url), compareText);
  if (site === undefined || url === undefined) return null;
  const identity: PageIdentity = {
    key,
    site,
    // `other` if any record says so, below.
    kind: 'article',
    url,
    // No address gives a title: every title the records have is their own.
    title: '',
  };
  const lang = least(own.flatMap((page) => (page.lang === undefined ? [] : [page.lang])), compareText);
  if (lang !== undefined) identity.lang = lang;
  return identity;
}

/** The title `mergePage` would choose: a title of the page's own beats one read from its address. */
function chooseTitle(identity: PageIdentity, titles: readonly TitleCandidate[]): string {
  const own = titles.filter((c) => c.title !== identity.title && c.title !== c.address).map((c) => c.title);
  return least(own, compareText) ?? identity.title;
}

function mergePagesAndVisits(
  copies: readonly Readonly<Records>[],
  resolver: Resolver,
  removedAt: ReadonlyMap<string, number>,
  sites: readonly CustomSite[],
): { pages: Page[]; visits: Visit[] } {
  const groups = new Map<string, PageGroup>();
  const groupOf = (key: string): PageGroup => {
    let group = groups.get(key);
    if (!group) {
      group = { own: [], urls: [], titles: [], v1Visits: 0, observations: [] };
      groups.set(key, group);
    }
    return group;
  };
  const addressTitle = (key: string, url?: string): string =>
    identifyKey(key, sites)?.title ?? (url === undefined ? undefined : identifyPage(url, sites)?.title) ?? '';

  for (const copy of copies) {
    const v1 = new Map<string, number>();
    for (const page of copy.pages) {
      const key = resolver.key(page.key);
      const group = groupOf(key);
      if (key === page.key) {
        group.own.push(page);
        group.urls.push(page.url);
      }
      group.titles.push({ title: page.title, address: addressTitle(page.key, page.url) });
      v1.set(key, (v1.get(key) ?? 0) + (page.v1Visits ?? 0));
    }
    for (const [key, count] of v1) groupOf(key).v1Visits = Math.max(groupOf(key).v1Visits, count);
    for (const visit of copy.visits) {
      const key = resolver.key(visit.page);
      const removal = Math.max(removedAt.get(visit.page) ?? -Infinity, removedAt.get(key) ?? -Infinity);
      if (visit.time <= removal) continue;
      groupOf(key).observations.push(observationOf(visit));
    }
  }

  const pages: Page[] = [];
  const visits: Visit[] = [];
  for (const key of [...groups.keys()].sort(compareText)) {
    const group = groups.get(key);
    if (!group) continue;
    const identity = identifyKey(key, sites) ?? identityOfRecords(key, group.own);
    // Visits of a key no address gives and no record describes cannot make a page.
    if (!identity) continue;
    const result = mergePage({ key, identity, stored: undefined, storedVisits: [], incoming: group.observations, urls: group.urls, titles: group.titles });
    let page = result.page;
    if (!page) {
      // No visit is left: the page stays only if a record has it and no removal covers it.
      const last = Math.max(...group.own.map((own) => own.lastVisit));
      if (group.own.length === 0 || (removedAt.get(key) ?? -Infinity) >= last) continue;
      page = {
        key,
        site: identity.site,
        kind: identity.kind,
        url: least(group.urls, compareText) ?? identity.url,
        title: chooseTitle(identity, group.titles),
        firstVisit: Math.min(...group.own.map((own) => own.firstVisit)),
        lastVisit: last,
        visitCount: 0,
      };
      if (identity.lang !== undefined) page.lang = identity.lang;
    }
    // Enrichment turns a page `other` when its site says so; the address alone cannot.
    if (group.own.some((own) => own.kind === 'other')) page.kind = 'other';
    if (group.v1Visits > 0) page.v1Visits = group.v1Visits;
    pages.push(page);
    visits.push(...result.put.sort((x, y) => x.time - y.time));
  }
  return { pages, visits };
}

// ---------------------------------------------------------------------------------------------
// Overrides and the reading list

/**
 * Records of one copy by the key they belong to: the key's own, and those filed under its aliases.
 * A store holds one record per key; a file may repeat one, and the newest is then its own.
 */
function byOwner<T extends { key: string }>(records: readonly T[], resolver: Resolver, time: (record: T) => number): Map<string, { own?: T; aliases: T[] }> {
  const owners = new Map<string, { own?: T; aliases: T[] }>();
  for (const record of records) {
    const key = resolver.key(record.key);
    let owner = owners.get(key);
    if (!owner) {
      owner = { aliases: [] };
      owners.set(key, owner);
    }
    if (key !== record.key) owner.aliases.push(record);
    else owner.own = owner.own === undefined ? record : newer(owner.own, record, time);
  }
  return owners;
}

function overrideTime(override: Override): number {
  return override.at ?? -Infinity;
}

function entryTime(entry: ReadingEntry): number {
  return Math.max(entry.savedAt, entry.readAt ?? -Infinity, entry.unreadAt ?? -Infinity);
}

/** One copy's overrides: those of an alias fill what the key's own lacks, as `mergePages` does. */
function foldOverrides(records: readonly Override[], resolver: Resolver): Map<string, Override> {
  const folded = new Map<string, Override>();
  for (const [key, { own, aliases }] of byOwner(records, resolver, overrideTime)) {
    // Oldest first, so that of two aliases' choices the newer is applied last and stays.
    const sorted = [...aliases].sort((x, y) => compareRecords(x, y, overrideTime));
    folded.set(key, Object.assign({}, ...sorted, own, { key }) as Override);
  }
  return folded;
}

/** One copy's reading list: the key's own entry wins over those filed under its aliases, as in `mergePages`. */
function foldReading(entries: readonly ReadingEntry[], resolver: Resolver): Map<string, ReadingEntry> {
  const folded = new Map<string, ReadingEntry>();
  for (const [key, { own, aliases }] of byOwner(entries, resolver, entryTime)) {
    const chosen = own ?? aliases.reduce((best, entry) => newer(best, entry, entryTime));
    folded.set(key, { ...chosen, key });
  }
  return folded;
}

function settle<T extends { key: string }>(copies: readonly Map<string, T>[], time: (record: T) => number): T[] {
  const settled = new Map<string, T>();
  for (const copy of copies) {
    for (const [key, record] of copy) {
      const known = settled.get(key);
      settled.set(key, known === undefined ? record : newer(known, record, time));
    }
  }
  return [...settled.values()].sort((x, y) => compareText(x.key, y.key));
}

// ---------------------------------------------------------------------------------------------

/**
 * The records of both copies as one. `mergeRecords(a, b)` equals `mergeRecords(b, a)`, and
 * merging its result with `a` or `b` again gives it back. Lists come out sorted by key (visits by
 * page, then time), so equal archives give equal results.
 */
export function mergeRecords(a: Readonly<Records>, b: Readonly<Records>): Records {
  const sites = mergeSites(a.sites, b.sites);
  const aliases = mergeAliases(a.aliases, b.aliases);
  const resolver = new Resolver(new Map(aliases.map((alias) => [alias.alias, alias.key])), sites);
  const removed = mergeRemoved(a.removed, b.removed);
  const removedAt = new Map(removed.map((record) => [record.key, record.at]));
  const { pages, visits } = mergePagesAndVisits([a, b], resolver, removedAt, sites);
  const overrides = settle([foldOverrides(a.overrides, resolver), foldOverrides(b.overrides, resolver)], overrideTime);
  const reading = settle([foldReading(a.reading, resolver), foldReading(b.reading, resolver)], entryTime);
  return { pages, visits, aliases, overrides, removed, reading, sites };
}
