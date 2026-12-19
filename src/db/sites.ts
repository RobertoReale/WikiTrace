// The owner's custom sites, kept in the `meta` store under `customSites` (BRIEF.md section 5):
// the registry `matchSite` reads. Version 1's sites arrive here (task 2.6); live tracking and the
// Settings page start reading it with task 6.3.

import { customSiteHost, type CustomSite } from '../core/sites';
import { read, type ArchiveDb } from './index';

/** The `meta` record that holds the custom sites. */
export const CUSTOM_SITES_META = 'customSites';

/**
 * The sites in a stored value, whatever it holds: entries whose host is not one `customSiteHost`
 * would give are dropped, and so are repeats, so a damaged record never breaks matching.
 */
export function parseCustomSites(value: unknown): CustomSite[] {
  if (!Array.isArray(value)) return [];
  const hosts = new Set<string>();
  for (const entry of value as unknown[]) {
    const host = typeof entry === 'object' && entry !== null ? (entry as { host?: unknown }).host : undefined;
    if (typeof host === 'string' && customSiteHost(host) === host) hosts.add(host);
  }
  return [...hosts].map((host) => ({ host }));
}

/** The custom sites, oldest first; none when none were saved. */
export async function loadCustomSites(db: ArchiveDb): Promise<CustomSite[]> {
  const record = await read(db, ['meta'], (tx) => tx.objectStore('meta').get(CUSTOM_SITES_META));
  return parseCustomSites(record?.value);
}
