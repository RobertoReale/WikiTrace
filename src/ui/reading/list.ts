// The Reading list's items (PLAN.md task 6.4): what each saved page shows, whether it has been
// read, and the search, filters and sort, as pure functions tested in plain Node. `load.ts` reads
// the archive; `view.tsx` shows the result.

import { identifyPage } from '../../core/keys';
import { siteSwitch } from '../../core/navigation';
import { customSiteHost, type CustomSite } from '../../core/sites';
import type { ReadingEntry } from '../../core/types';
import { foldText } from '../graph/search';
import { siteName } from '../popup/state';

/** How an item came to be read. */
export interface ReadState {
  at: number;
  /** `visit`: the page was visited after it was saved; `hand`: the owner marked it. */
  by: 'visit' | 'hand';
}

export interface ReadingItem {
  key: string;
  title: string;
  url: string;
  /** Empty for none. */
  category: string;
  savedAt: number;
  /** As the interface names the site: Wikipedia, Treccani, Il Post, a custom site's host, else the address's host. */
  site: string;
  /** Null while unread. */
  read: ReadState | null;
  /** Title, category, site and address, without accents or capitals, for the search. */
  text: string;
}

/**
 * The moment after which a visit marks the entry read: when it was saved, or when the owner last
 * marked it unread.
 */
export function readSince(entry: Pick<ReadingEntry, 'savedAt' | 'unreadAt'>): number {
  return Math.max(entry.savedAt, entry.unreadAt ?? -Infinity);
}

/** Whether, and how, an entry has been read; `firstVisit` is the start of its page's first visit after `readSince`. */
export function readStateOf(entry: Pick<ReadingEntry, 'readAt'>, firstVisit: number | undefined): ReadState | null {
  if (entry.readAt !== undefined) return { at: entry.readAt, by: 'hand' };
  return firstVisit === undefined ? null : { at: firstVisit, by: 'visit' };
}

/** The site of a saved address, as the interface names it. */
export function siteOf(url: string, custom: readonly CustomSite[] = []): string {
  const identity = identifyPage(url, custom);
  if (identity !== null) return siteName(siteSwitch(identity, url, custom));
  const host = customSiteHost(url);
  if (host !== null) return host;
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export function itemOf(entry: ReadingEntry, site: string, read: ReadState | null): ReadingItem {
  return {
    key: entry.key,
    title: entry.title,
    url: entry.url,
    category: entry.category,
    savedAt: entry.savedAt,
    site,
    read,
    text: foldText([entry.title, entry.category, site, entry.url].join(' ')),
  };
}

// ---------------------------------------------------------------------------------------------
// Filters and sort

export type ReadFilter = 'all' | 'unread' | 'read';

export interface ReadingFilters {
  query: string;
  /** Exact; empty for the items with no category; undefined for all. */
  category?: string | undefined;
  site?: string | undefined;
  status: ReadFilter;
}

export const NO_FILTERS: ReadingFilters = { query: '', status: 'all' };

export type ReadingSort = 'newest' | 'oldest' | 'title' | 'site' | 'category';

export const SORTS: readonly { id: ReadingSort; label: string }[] = [
  { id: 'newest', label: 'Newest saved' },
  { id: 'oldest', label: 'Oldest saved' },
  { id: 'title', label: 'Title' },
  { id: 'site', label: 'Site' },
  { id: 'category', label: 'Category' },
];

export function narrows(filters: ReadingFilters): boolean {
  return filters.query.trim() !== '' || filters.category !== undefined || filters.site !== undefined || filters.status !== 'all';
}

export function filterItems(items: readonly ReadingItem[], filters: ReadingFilters): ReadingItem[] {
  const words = foldText(filters.query).split(' ').filter((word) => word !== '');
  return items.filter(
    (item) =>
      (filters.category === undefined || item.category === filters.category) &&
      (filters.site === undefined || item.site === filters.site) &&
      (filters.status === 'all' || (filters.status === 'read') === (item.read !== null)) &&
      words.every((word) => item.text.includes(word)),
  );
}

// Letters first, then accents and case, so that "Entropia" comes just before "Entropìa".
const collator = new Intl.Collator('en', { numeric: true });

/** Newest saved first, then by title, so that equal keys keep one order. */
function byNewest(a: ReadingItem, b: ReadingItem): number {
  return b.savedAt - a.savedAt || collator.compare(a.title, b.title) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

/** Sorted for `sort`; items with no category come after the named ones. */
export function sortItems(items: readonly ReadingItem[], sort: ReadingSort): ReadingItem[] {
  const sorted = [...items];
  switch (sort) {
    case 'newest':
      return sorted.sort(byNewest);
    case 'oldest':
      return sorted.sort((a, b) => a.savedAt - b.savedAt || byNewest(a, b));
    case 'title':
      return sorted.sort((a, b) => collator.compare(a.title, b.title) || byNewest(a, b));
    case 'site':
      return sorted.sort((a, b) => collator.compare(a.site, b.site) || byNewest(a, b));
    case 'category':
      return sorted.sort((a, b) => Number(a.category === '') - Number(b.category === '') || collator.compare(a.category, b.category) || byNewest(a, b));
  }
}

/** Each value of `field` the items have, with how many have it, in order; the empty category last. */
export function valuesOf(items: readonly ReadingItem[], field: 'category' | 'site'): { value: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item[field], (counts.get(item[field]) ?? 0) + 1);
  return [...counts]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => Number(a.value === '') - Number(b.value === '') || collator.compare(a.value, b.value));
}
