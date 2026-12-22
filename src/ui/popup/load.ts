// What the popup reads of the archive for the page a tab shows, and what its buttons write.
// Everything the first paint needs is read in one transaction of keyed reads: the page, its
// newest visits through the index on `[page, time]`, its facts, override and reading-list entry.
// Nothing scans a store, so the popup opens as fast on a large archive as on an empty one
// (PLAN.md task 6.3: ready within 200 ms on `large`).

import type { Tracking } from '../../core/navigation';
import { parseSettings, SETTINGS_META } from '../../core/settings';
import { chooseTopic, topicName, UNSORTED, type TopicChoice } from '../../core/topics';
import type { CustomSite } from '../../core/sites';
import type { Page } from '../../core/types';
import { displayedVisits } from '../../core/visits';
import { read, type ArchiveDb } from '../../db/index';
import { addressKey, addToReading as saveToReading, type NewReadingEntry } from '../../db/reading';
import { CUSTOM_SITES_META, parseCustomSites } from '../../db/sites';
import { subjectLabel } from '../../graph/build';
import { CACHE_FORMAT, CACHE_NAME } from '../../worker/cache-name';
import { tabState, type TabState } from './state';

/** How many of the newest visits the popup lists. */
export const RECENT_VISITS = 8;

/** What the archive holds of the page a tab shows. */
export interface RecordedPage {
  /** The canonical key, after the aliases: a redirect's page is its target's. */
  key: string;
  title: string;
  url: string;
  kind: Page['kind'];
  /** As the interface counts them, version 1's undated visits included. */
  visits: number;
  firstVisit: number;
  lastVisit: number;
  /** The start of each of the newest visits, newest first. */
  recent: number[];
  /** Steps 1, 2 and 4 of BRIEF.md section 9, which need this page alone; undefined when none gives one. */
  topic?: TopicChoice;
  /** The subject Focus opens on: the page's Wikidata item, else its key. */
  subject: string;
}

export interface PopupRead {
  tracking: Tracking;
  state: TabState;
  /** Null when the archive has no such page: not visited yet, removed, or only seen paused. */
  page: RecordedPage | null;
  /** Whether the reading list holds the page. */
  reading: boolean;
}

/**
 * Reads what decides tracking, what that makes of the tab's address and, for a page of a tracked
 * site, what the archive holds of it, all of one moment.
 */
export function readPopup(db: ArchiveDb, url: string | undefined): Promise<PopupRead> {
  return read(db, ['meta', 'aliases', 'pages', 'visits', 'facts', 'overrides', 'reading'], async (tx) => {
    const meta = tx.objectStore('meta');
    const [settings, custom] = await Promise.all([meta.get(SETTINGS_META), meta.get(CUSTOM_SITES_META)]);
    const tracking: Tracking = { settings: parseSettings(settings?.value), custom: parseCustomSites(custom?.value) };
    const state = tabState(url, tracking);
    // Any web page can be saved to read later; one of no tracked site is kept under its address.
    const address = url === undefined || state.kind === 'browser' ? null : addressKey(url);
    const savedByAddress = address === null ? Promise.resolve(undefined) : tx.objectStore('reading').get(address);
    if (state.kind !== 'tracked') return { tracking, state, page: null, reading: (await savedByAddress) !== undefined };
    const { identity } = state;

    const aliases = tx.objectStore('aliases');
    let key = identity.key;
    const seen = new Set([key]);
    for (;;) {
      const next = (await aliases.get(key))?.key;
      if (next === undefined || seen.has(next)) break;
      seen.add(next);
      key = next;
    }

    const [stored, facts, override, reading, readingOwn, readingAddress] = await Promise.all([
      tx.objectStore('pages').get(key),
      tx.objectStore('facts').get(key),
      tx.objectStore('overrides').get(key),
      tx.objectStore('reading').get(key),
      key === identity.key ? undefined : tx.objectStore('reading').get(identity.key),
      // Saved before its site was tracked.
      savedByAddress,
    ]);
    const inReading = reading !== undefined || readingOwn !== undefined || readingAddress !== undefined;
    if (stored === undefined) return { tracking, state, page: null, reading: inReading };

    const recent: number[] = [];
    const range = IDBKeyRange.bound([key, -Infinity], [key, Infinity]);
    let cursor = await tx.objectStore('visits').index('page-time').openCursor(range, 'prev');
    while (cursor !== null && recent.length < RECENT_VISITS) {
      recent.push(cursor.value.time);
      cursor = await cursor.continue();
    }

    const page: RecordedPage = {
      key,
      title: subjectLabel({ page: stored, facts }),
      url: stored.url,
      kind: stored.kind,
      visits: displayedVisits(stored),
      firstVisit: stored.firstVisit,
      lastVisit: stored.lastVisit,
      recent,
      subject: facts?.qid ?? key,
    };
    // Step 3 (the topic of the Wikipedia article with the same Wikidata item) would need every
    // page's facts: `graphTopic` reads what the last graph built gave instead.
    const topic = chooseTopic({ key, site: stored.site, facts, override }, new Map());
    if (topic !== undefined) page.topic = topic;
    return { tracking, state, page, reading: inReading };
  });
}

/**
 * The topic the last graph built gave the page, for a page whose own facts give none: it took the
 * same subject's article and the neighbours into account. Undefined when there is no graph of this
 * version, or it does not know the page. Read apart from `readPopup`: the record is large.
 */
export async function graphTopic(db: ArchiveDb, key: string): Promise<TopicChoice | undefined> {
  const record = await read(db, ['derived'], (tx) => tx.objectStore('derived').get(CACHE_NAME));
  const value = record?.value as { format?: unknown; clustering?: { pageTopics?: unknown } } | undefined;
  const topics = value?.format === CACHE_FORMAT ? value.clustering?.pageTopics : undefined;
  // Written by this version's graph worker (the format says so), so of the shape it declares.
  return topics instanceof Map ? (topics as Map<string, TopicChoice>).get(key) : undefined;
}

/**
 * Puts the page in the reading list, its topic as the category; an entry already there, under any
 * of the page's keys, is left as it is. `key` is the page's, after its aliases; a page of no
 * tracked site has none. Resolves true when it added one.
 */
export function addToReading(
  db: ArchiveDb,
  entry: { key?: string | undefined; title: string; url: string; topic?: TopicChoice | undefined },
  now: number = Date.now(),
  custom: readonly CustomSite[] = [],
): Promise<boolean> {
  const category = entry.topic === undefined || entry.topic.topic === UNSORTED ? '' : topicName(entry.topic.topic);
  const saved: NewReadingEntry = { url: entry.url, title: entry.title, category };
  if (entry.key !== undefined) saved.key = entry.key;
  return saveToReading(db, saved, { custom, now });
}
