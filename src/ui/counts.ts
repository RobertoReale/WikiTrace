// How many pages and visits the archive holds for each site: the dashboard's first summary.

import { DEFAULT_SITES } from '../core/sites';
import type { Page, SiteId } from '../core/types';
import { displayedVisits } from '../core/visits';
import { read, type ArchiveDb, type StoreName } from '../db/index';

export interface SiteCount {
  site: SiteId;
  /** As the interface shows it. */
  name: string;
  pages: number;
  visits: number;
}

/** The stores `countBySite` reads: a change to one of them changes the counts. */
export const COUNT_STORES: readonly StoreName[] = ['pages'];

const NAMES: Record<SiteId, string> = {
  ...(Object.fromEntries(DEFAULT_SITES.map((site) => [site.id, site.name])) as Record<Exclude<SiteId, 'custom'>, string>),
  custom: 'Other sites',
};

const ORDER: readonly SiteId[] = [...DEFAULT_SITES.map((site) => site.id), 'custom'];

/** The sites that have pages, in the registry's order, custom sites last and together. */
export function tally(pages: readonly Pick<Page, 'site' | 'visitCount' | 'v1Visits'>[]): SiteCount[] {
  const counts = new Map<SiteId, SiteCount>();
  for (const page of pages) {
    const count = counts.get(page.site) ?? { site: page.site, name: NAMES[page.site], pages: 0, visits: 0 };
    count.pages += 1;
    count.visits += displayedVisits(page);
    counts.set(page.site, count);
  }
  return ORDER.flatMap((site) => counts.get(site) ?? []);
}

/** Each page carries its visit count, kept in the same transaction as its visits. */
export async function countBySite(db: ArchiveDb): Promise<SiteCount[]> {
  return tally(await read(db, ['pages'], (tx) => tx.objectStore('pages').getAll()));
}
