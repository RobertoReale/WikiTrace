// The owner's custom sites, kept in the `meta` store under `customSites` (BRIEF.md section 5):
// the registry `matchSite` reads. Version 1's sites arrive here (task 2.6); live tracking, the
// popup's "Track this site" and the Settings page read and change it (task 6.3).

import { parseSettings, SETTINGS_META } from '../core/settings';
import { customSiteHost, matchSite, type CustomSite } from '../core/sites';
import type { Page } from '../core/types';
import { read, write, type ArchiveDb } from './index';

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

/** What adding a site did. */
export interface AddedSite {
  /** The host stored, as `customSiteHost` normalised what was given. */
  host: string;
  /** False when the registry already held it. */
  added: boolean;
}

/**
 * Adds a site, given as a host or any address of it. Null when it names no host, or one a default
 * site answers for. Entries this version cannot read are kept: a later version may have written
 * them.
 */
export function addCustomSite(db: ArchiveDb, input: string): Promise<AddedSite | null> {
  const host = customSiteHost(input);
  if (host === null) return Promise.resolve(null);
  return write(db, ['meta'], async (tx) => {
    const meta = tx.objectStore('meta');
    const raw: unknown = (await meta.get(CUSTOM_SITES_META))?.value;
    if (parseCustomSites(raw).some((site) => site.host === host)) return { host, added: false };
    await meta.put({ name: CUSTOM_SITES_META, value: [...(Array.isArray(raw) ? (raw as unknown[]) : []), { host }] });
    return { host, added: true };
  });
}

/**
 * Removes a site from the registry, and from the sites paused, in one transaction. Its pages stay:
 * `removeSitePages` takes them when the owner asks. Resolves false when the site was not there.
 */
export function removeCustomSite(db: ArchiveDb, host: string): Promise<boolean> {
  return write(db, ['meta'], async (tx) => {
    const meta = tx.objectStore('meta');
    const raw: unknown = (await meta.get(CUSTOM_SITES_META))?.value;
    if (!Array.isArray(raw)) return false;
    const kept = (raw as unknown[]).filter((entry) => typeof entry !== 'object' || entry === null || (entry as { host?: unknown }).host !== host);
    if (kept.length === raw.length) return false;
    await meta.put({ name: CUSTOM_SITES_META, value: kept });
    const stored = (await meta.get(SETTINGS_META))?.value;
    const settings = parseSettings(stored);
    if (settings.pausedSites.includes(host)) {
      const others = typeof stored === 'object' && stored !== null ? stored : {};
      await meta.put({ name: SETTINGS_META, value: { ...others, ...settings, pausedSites: settings.pausedSites.filter((site) => site !== host) } });
    }
    return true;
  });
}

/**
 * The pages of the archive that belong to `host` among the sites of `custom`: the custom-site pages
 * whose address `matchSite` gives to that site, as it would for a new visit, so that a page another
 * registered site answers for is not taken with it.
 */
export async function pagesOfSite(db: ArchiveDb, host: string, custom: readonly CustomSite[]): Promise<Page[]> {
  const sites = custom.some((site) => site.host === host) ? custom : [...custom, { host }];
  const pages = await read(db, ['pages'], (tx) =>
    tx.objectStore('pages').index('site-lastVisit').getAll(IDBKeyRange.bound(['custom', -Infinity], ['custom', Infinity])),
  );
  return pages.filter((page) => {
    let pageHost: string;
    try {
      pageHost = new URL(page.url).host;
    } catch {
      return false;
    }
    const match = matchSite(pageHost, sites);
    return match?.site === 'custom' && match.host === host;
  });
}
