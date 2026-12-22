// What a subject's panel reads of the archive and writes back (PLAN.md task 5.2): its pages with
// the addresses that open them, its visits with their dates, and the owner's topic for it.
//
// A subject is one page or several pages of one Wikidata item, and an override is kept per page
// (BRIEF.md section 5). So the owner's topic for a subject is written on each of its pages: the
// graph's topic for the subject is then the override whichever page ranks first (src/graph/
// clusters.ts), and a page read later on its own keeps the owner's word too (invariant 7).

import { isTopicId } from '../../core/topics';
import type { Override, SiteId, TopicId } from '../../core/types';
import { displayedVisits } from '../../core/visits';
import { read, write, type ArchiveDb } from '../../db/index';

export interface SubjectPage {
  key: string;
  /** As the page's site writes it when enrichment read it, else as recorded. */
  title: string;
  /** An address that opens the page, or undefined when the stored one is not http(s). */
  url: string | undefined;
  site: SiteId;
  lang: string | undefined;
  /** Its displayed visit count (`displayedVisits`). */
  visits: number;
}

export interface SubjectData {
  /** In the order given: the subject's, the most visited first. */
  pages: SubjectPage[];
  /** The times of its recorded visits, the newest first. */
  visits: number[];
  /** Visits version 1 counted without a time, beyond the recorded ones. */
  undated: number;
  /** The owner's topic: the same override on every page, `mixed` when they differ, undefined when none has one. */
  override: TopicId | 'mixed' | undefined;
}

/** Only an address the browser opens as a page: a link from the archive must never run anything. */
function openable(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

/** Reads what the panel shows of the pages `keys`, in one transaction. */
export function loadSubject(db: ArchiveDb, keys: readonly string[]): Promise<SubjectData> {
  return read(db, ['pages', 'facts', 'visits', 'overrides'], async (tx) => {
    const visitsByPage = tx.objectStore('visits').index('page-time');
    const rows = await Promise.all(
      keys.map(async (key) => {
        const [page, facts, visits, override] = await Promise.all([
          tx.objectStore('pages').get(key),
          tx.objectStore('facts').get(key),
          visitsByPage.getAll(IDBKeyRange.bound([key, -Infinity], [key, Infinity])),
          tx.objectStore('overrides').get(key),
        ]);
        return { key, page, facts, visits, override };
      }),
    );
    const pages: SubjectPage[] = [];
    const times: number[] = [];
    let undated = 0;
    const overrides = new Set<TopicId | undefined>();
    for (const { key, page, facts, visits, override } of rows) {
      const topic = override?.topic;
      overrides.add(isTopicId(topic) ? topic : undefined);
      if (!page) continue;
      pages.push({
        key,
        title: facts?.title ?? page.title,
        url: openable(page.url),
        site: page.site,
        lang: page.lang,
        visits: displayedVisits(page),
      });
      for (const visit of visits) times.push(visit.time);
      undated += Math.max(0, (page.v1Visits ?? 0) - visits.length);
    }
    times.sort((a, b) => b - a);
    const [only] = overrides;
    const override = overrides.size > 1 ? 'mixed' : only;
    return { pages, visits: times, undated, override };
  });
}

/**
 * Gives every page of `keys` the topic `topic`, or takes the owner's topic away from them when it
 * is undefined, dated `at`. A record left without a topic is kept with its time, the cluster names
 * and version 1's categories that share the store included: a merge with an older backup then
 * knows the owner took the topic away (src/core/merge.ts).
 */
export function setSubjectTopic(db: ArchiveDb, keys: readonly string[], topic: TopicId | undefined, at: number = Date.now()): Promise<void> {
  return write(db, ['overrides'], async (tx) => {
    const store = tx.objectStore('overrides');
    await Promise.all(
      keys.map(async (key) => {
        const current = await store.get(key);
        const next: Override = { ...current, key, at };
        if (topic === undefined) delete next.topic;
        else next.topic = topic;
        await store.put(next);
      }),
    );
  });
}
