// Reads the reading list, and whether each entry has been read, in one transaction (PLAN.md task
// 6.4). An entry is read by itself once its page has a visit after it was saved: that is worked out
// here from the visits, through the index on `[page, time]`, rather than written when a visit
// arrives, so live tracking and every import mark it alike without touching the list
// (src/db/reading.ts).
//
// An entry's page is the one its key names, after the aliases, or failing that the one its
// address gives with today's sites: an entry saved, or brought from version 1, before its site was
// tracked finds the visits recorded since.

import { identifyPage } from '../../core/keys';
import type { ReadingEntry } from '../../core/types';
import { read, type ArchiveDb, type StoreName } from '../../db/index';
import { CUSTOM_SITES_META, parseCustomSites } from '../../db/sites';
import { itemOf, readSince, readStateOf, siteOf, type ReadingItem } from './list';

/** The stores the items are made of: a change to one of them reads them again. */
export const READING_STORES: readonly StoreName[] = ['reading', 'pages', 'visits', 'aliases', 'meta'];

/** Every entry of the reading list, with its site and whether it has been read. */
export function loadReading(db: ArchiveDb): Promise<ReadingItem[]> {
  return read(db, ['reading', 'pages', 'visits', 'aliases', 'meta'], async (tx) => {
    const [entries, customRecord] = await Promise.all([tx.objectStore('reading').getAll(), tx.objectStore('meta').get(CUSTOM_SITES_META)]);
    const custom = parseCustomSites(customRecord?.value);
    const aliases = tx.objectStore('aliases');
    const pages = tx.objectStore('pages');
    const visits = tx.objectStore('visits').index('page-time');

    const canonical = async (key: string): Promise<string> => {
      const seen = new Set([key]);
      let current = key;
      for (;;) {
        const next = (await aliases.get(current))?.key;
        if (next === undefined || seen.has(next)) return current;
        seen.add(next);
        current = next;
      }
    };

    /** The start of the first visit to the entry's page after `readSince`, if there is one. */
    const firstVisit = async (entry: ReadingEntry): Promise<number | undefined> => {
      const since = readSince(entry);
      const candidates = [entry.key, identifyPage(entry.url, custom)?.key].filter((key): key is string => key !== undefined);
      for (const candidate of new Set(candidates)) {
        const key = await canonical(candidate);
        const page = await pages.get(key);
        if (page === undefined) continue;
        if (page.lastVisit <= since) return undefined;
        const cursor = await visits.openCursor(IDBKeyRange.bound([key, since], [key, Infinity], true, false));
        return cursor?.value.time;
      }
      return undefined;
    };

    return Promise.all(
      entries.map(async (entry) => itemOf(entry, siteOf(entry.url, custom), readStateOf(entry, entry.readAt === undefined ? await firstVisit(entry) : undefined))),
    );
  });
}
