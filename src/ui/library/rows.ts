// The Library's rows (BRIEF.md section 11, PLAN.md task 6.1): one per page of the archive, with
// what the table shows, sorts and filters on, and the folded text a search scans.
//
// The text of every row is folded once, when the archive is read, so that a key press is a scan
// of short strings and no more (BRIEF.md section 12: typing in search to results in 150 ms).
// Sorting and filtering are pure and kept apart from the view, so that they are tested in plain
// Node.

import { chooseTopic, isTopicId, subjectTopics, UNSORTED, type PageTopic, type TopicChoice, type TopicPage, type TopicReason } from '../../core/topics';
import type { Facts, Override, Page, PageKind, SiteId } from '../../core/types';
import { displayedVisits } from '../../core/visits';
import { read, type ArchiveDb, type StoreName } from '../../db/index';
import { subjectLabel } from '../../graph/build';
import { CACHE_FORMAT, CACHE_NAME } from '../../worker/cache-name';
import { dayStart } from '../graph/filters';
import { foldText } from '../graph/search';

export interface LibraryRow {
  key: string;
  site: SiteId;
  kind: PageKind;
  /** An address that opens the page. */
  url: string;
  /** As the graph names the page: the site's own title, a Wikipedia article's key, else the tab's title. */
  title: string;
  lang?: string;
  description?: string;
  tags: readonly string[];
  /** As the interface counts them, version 1's undated visits included. */
  visits: number;
  firstVisit: number;
  lastVisit: number;
  topic: PageTopic;
  /** Which step of BRIEF.md section 9 gave the topic; `override` when it is the owner's. */
  reason: TopicReason;
  /** The subject the page belongs to in the graph: its Wikidata item, else its key. */
  subject: string;
  /** Title, description and tags, without accents or capitals, for the search. */
  text: string;
}

/** The stores the rows are made of: a change to one of them makes them again. */
export const ROW_STORES: readonly StoreName[] = ['pages', 'facts', 'overrides'];

/** The store the topics found from a page's neighbours are read from. */
export const GRAPH_TOPIC_STORES: readonly StoreName[] = ['derived'];

/**
 * The rows of `pages`. A page's topic is the choice of steps 1 to 4, made here so that an override
 * shows at once; failing those, the topic the last graph built gave it from its neighbours (step
 * 5, `graphTopics`), which only the graph can work out; failing that, unsorted.
 */
export function rowsOf(
  pages: readonly Page[],
  facts: readonly Facts[],
  overrides: readonly Override[],
  graphTopics: ReadonlyMap<string, TopicChoice> = new Map(),
): LibraryRow[] {
  const factsOf = new Map(facts.map((record) => [record.key, record]));
  const overrideOf = new Map(overrides.map((record) => [record.key, record]));
  const topicPages = pages.map((page): TopicPage => ({ key: page.key, site: page.site, facts: factsOf.get(page.key), override: overrideOf.get(page.key) }));
  const bySubject = subjectTopics([...topicPages].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)));
  return pages.map((page, index) => {
    const pageFacts = factsOf.get(page.key);
    const topicPage = topicPages[index];
    const own = topicPage === undefined ? undefined : chooseTopic(topicPage, bySubject);
    // Only the neighbours' topic is taken from the graph: anything else it says may be older than
    // the owner's last override, which steps 1 to 4 above already read.
    const cached = graphTopics.get(page.key);
    const choice: TopicChoice = own ?? (cached?.reason === 'neighbours' && isTopicId(cached.topic) ? cached : { topic: UNSORTED, reason: 'unsorted' });
    const title = subjectLabel({ page, facts: pageFacts });
    const tags = pageFacts?.tags ?? [];
    const row: LibraryRow = {
      key: page.key,
      site: page.site,
      kind: page.kind,
      url: page.url,
      title,
      tags,
      visits: displayedVisits(page),
      firstVisit: page.firstVisit,
      lastVisit: page.lastVisit,
      topic: choice.topic,
      reason: choice.reason,
      subject: pageFacts?.qid ?? page.key,
      text: [title, pageFacts?.description ?? '', ...tags].map(foldText).join('\n'),
    };
    if (page.lang !== undefined) row.lang = page.lang;
    if (pageFacts?.description !== undefined) row.description = pageFacts.description;
    return row;
  });
}

/** What the rows are made of. */
export interface RowData {
  pages: Page[];
  facts: Facts[];
  overrides: Override[];
}

/** Reads the rows' stores in one transaction, so that they are of one moment. */
export function loadRowData(db: ArchiveDb): Promise<RowData> {
  return read(db, ['pages', 'facts', 'overrides'], async (tx) => {
    const [pages, facts, overrides] = await Promise.all([
      tx.objectStore('pages').getAll(),
      tx.objectStore('facts').getAll(),
      tx.objectStore('overrides').getAll(),
    ]);
    return { pages, facts, overrides };
  });
}

/** Each page's topic in the last graph built, when there is one of this version; else none. */
export async function loadGraphTopics(db: ArchiveDb): Promise<Map<string, TopicChoice>> {
  const record = await read(db, ['derived'], (tx) => tx.objectStore('derived').get(CACHE_NAME));
  const value = record?.value as { format?: unknown; clustering?: { pageTopics?: unknown } } | undefined;
  const topics = value?.format === CACHE_FORMAT ? value.clustering?.pageTopics : undefined;
  return topics instanceof Map ? (topics as Map<string, TopicChoice>) : new Map();
}

// ---------------------------------------------------------------------------------------------
// Filters

export interface LibraryFilters {
  /** Typed text; matched without accents or capitals against title, description and tags. */
  query: string;
  site?: SiteId | undefined;
  topic?: PageTopic | undefined;
  /** Days as `yyyy-mm-dd`, both included: pages with a visit between them. */
  from?: string | undefined;
  to?: string | undefined;
  /** Whether pages that are not articles (home pages, searches, talk pages) are listed. */
  others: boolean;
}

export const NO_FILTERS: LibraryFilters = { query: '', others: false };

/** The period of `filters` in ms, `to` excluded; undefined when there is none. */
export function periodOf(filters: Pick<LibraryFilters, 'from' | 'to'>): { from: number; to: number } | undefined {
  const from = filters.from === undefined ? undefined : dayStart(filters.from);
  const toStart = filters.to === undefined ? undefined : dayStart(filters.to);
  if (from === undefined && toStart === undefined) return undefined;
  const to = toStart === undefined ? Infinity : new Date(toStart).setDate(new Date(toStart).getDate() + 1);
  return { from: from ?? -Infinity, to };
}

/** The keys of the pages with a visit in `period`, through the visits' index on time. */
export function pagesVisitedIn(db: ArchiveDb, period: { from: number; to: number }): Promise<Set<string>> {
  return read(db, ['visits'], async (tx) => {
    const index = tx.objectStore('visits').index('time');
    const lower = Number.isFinite(period.from) ? period.from : undefined;
    const upper = Number.isFinite(period.to) ? period.to : undefined;
    const range =
      lower !== undefined && upper !== undefined
        ? IDBKeyRange.bound(lower, upper, false, true)
        : lower !== undefined
          ? IDBKeyRange.lowerBound(lower)
          : upper !== undefined
            ? IDBKeyRange.upperBound(upper, true)
            : undefined;
    const keys = new Set<string>();
    let cursor = await index.openCursor(range);
    while (cursor) {
      keys.add(cursor.value.page);
      cursor = await cursor.continue();
    }
    return keys;
  });
}

/**
 * The rows `filters` let in, in their order. `visited` holds the pages with a visit in the period,
 * when the filters name one; until it is known, the period lets every row in.
 */
export function filterRows(rows: readonly LibraryRow[], filters: LibraryFilters, visited?: ReadonlySet<string>): LibraryRow[] {
  const words = foldText(filters.query).split(' ').filter((word) => word !== '');
  return rows.filter(
    (row) =>
      (filters.others || row.kind === 'article') &&
      (filters.site === undefined || row.site === filters.site) &&
      (filters.topic === undefined || row.topic === filters.topic) &&
      (visited === undefined || visited.has(row.key)) &&
      words.every((word) => row.text.includes(word)),
  );
}

/** Whether `filters` hide anything besides pages that are not articles. */
export function narrows(filters: LibraryFilters): boolean {
  return foldText(filters.query) !== '' || filters.site !== undefined || filters.topic !== undefined || periodOf(filters) !== undefined;
}

// ---------------------------------------------------------------------------------------------
// Sorting

export type SortColumn = 'title' | 'site' | 'topic' | 'visits' | 'lastVisit';

export interface LibrarySort {
  column: SortColumn;
  descending: boolean;
}

/** The newest reading first, as the owner most often looks for what they just read. */
export const DEFAULT_SORT: LibrarySort = { column: 'lastVisit', descending: true };

/** The direction a column sorts in when first chosen: numbers and dates largest first, words A to Z. */
export function firstDirection(column: SortColumn): boolean {
  return column === 'visits' || column === 'lastVisit';
}

const collator = new Intl.Collator('it', { sensitivity: 'base', numeric: true });

function compareBy(column: SortColumn, topicNames: ReadonlyMap<PageTopic, string>): (a: LibraryRow, b: LibraryRow) => number {
  switch (column) {
    case 'title':
      return (a, b) => collator.compare(a.title, b.title);
    case 'site':
      return (a, b) => collator.compare(a.site, b.site);
    case 'topic':
      return (a, b) => collator.compare(topicNames.get(a.topic) ?? a.topic, topicNames.get(b.topic) ?? b.topic);
    case 'visits':
      return (a, b) => a.visits - b.visits;
    case 'lastVisit':
      return (a, b) => a.lastVisit - b.lastVisit;
  }
}

/**
 * `rows` sorted by `sort`, a new array. Ties go to the newest reading, then to the key, so one
 * archive always gives one order.
 */
export function sortRows(rows: readonly LibraryRow[], sort: LibrarySort, topicNames: ReadonlyMap<PageTopic, string>): LibraryRow[] {
  const primary = compareBy(sort.column, topicNames);
  const sign = sort.descending ? -1 : 1;
  return [...rows].sort((a, b) => sign * primary(a, b) || b.lastVisit - a.lastVisit || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
