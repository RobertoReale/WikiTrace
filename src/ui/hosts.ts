// The sites WikiTrace must reach, and which of them the browser lets it reach (PLAN.md task 7.2).
// Firefox lets the owner refuse or take back any host permission, and Chrome lets them restrict
// site access, so the manifest's `host_permissions` are a request, not a promise. Live tracking
// needs none of them; lookups need the encyclopedias' hosts and sync needs GitHub's.

import { SYNC_PERMISSIONS } from '../background/sync';
import { ENRICH_PERMISSIONS } from '../enrich/http';

/** Every host the manifest asks for, in its order (tests/unit/manifest.test.ts checks it). */
export const HOST_PERMISSIONS: readonly string[] = [...ENRICH_PERMISSIONS, ...SYNC_PERMISSIONS];

interface OriginsQuery {
  origins: string[];
}

/** The part of `chrome.permissions` used here; the browser may not have the events. */
export interface PermissionsArea {
  contains(query: OriginsQuery): Promise<boolean>;
  request(query: OriginsQuery): Promise<boolean>;
  onAdded?: PermissionsEvent;
  onRemoved?: PermissionsEvent;
}

export interface PermissionsEvent {
  addListener(listener: () => void): void;
  removeListener(listener: () => void): void;
}

/**
 * The hosts the browser does not let WikiTrace reach. A browser without `permissions` cannot
 * withhold any (nor give them back), so nothing is missing there.
 */
export async function missingHosts(area: PermissionsArea | undefined, hosts: readonly string[] = HOST_PERMISSIONS): Promise<string[]> {
  if (area === undefined) return [];
  const granted = await Promise.all(hosts.map((origin) => area.contains({ origins: [origin] })));
  return hosts.filter((_, i) => !granted[i]);
}

/**
 * Asks the owner for `missing`, then says which hosts are still missing. Firefox shows the
 * prompt only when `request` is called while the click is being handled, so nothing is awaited
 * before it.
 */
export async function askForHosts(area: PermissionsArea, missing: readonly string[]): Promise<string[]> {
  await area.request({ origins: [...missing] });
  return missingHosts(area, missing);
}

/** A host permission as the owner reads it: `https://*.wikipedia.org/*` is `wikipedia.org`. */
export function hostLabel(pattern: string): string {
  return pattern.replace(/^https:\/\/(\*\.)?/, '').replace(/\/\*$/, '');
}

/** What the notice says for `missing`: what is blocked, what waits for it, and what to do. */
export function hostAccessText(missing: readonly string[]): string {
  const enrich = missing.some((host) => ENRICH_PERMISSIONS.includes(host));
  const sync = missing.some((host) => (SYNC_PERMISSIONS as readonly string[]).includes(host));
  const waiting = [enrich ? 'looking up the pages you read there' : '', sync ? 'syncing with GitHub' : ''].filter((what) => what !== '');
  return (
    `The browser does not let WikiTrace reach ${missing.map(hostLabel).join(', ')}. ` +
    `Your visits are still recorded, but ${waiting.join(' and ')} waits until you allow access.`
  );
}
