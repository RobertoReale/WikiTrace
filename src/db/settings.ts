// The owner's settings in the `meta` store (see `src/core/settings.ts`).

import type { Tracking } from '../core/navigation';
import { parseSettings, SETTINGS_META, type Settings } from '../core/settings';
import { read, write, type ArchiveDb } from './index';
import { CUSTOM_SITES_META, parseCustomSites } from './sites';

/** The settings; their defaults when none were saved. */
export async function loadSettings(db: ArchiveDb): Promise<Settings> {
  const record = await read(db, ['meta'], (tx) => tx.objectStore('meta').get(SETTINGS_META));
  return parseSettings(record?.value);
}

/** What decides whether a page is recorded: the settings and the custom sites, of one moment. */
export function loadTracking(db: ArchiveDb): Promise<Tracking> {
  return read(db, ['meta'], async (tx) => {
    const meta = tx.objectStore('meta');
    const [settings, custom] = await Promise.all([meta.get(SETTINGS_META), meta.get(CUSTOM_SITES_META)]);
    return { settings: parseSettings(settings?.value), custom: parseCustomSites(custom?.value) };
  });
}

/**
 * Changes some settings and keeps the rest, including fields this version does not know, which
 * a later version may have written. Resolves with the settings as saved.
 */
export function saveSettings(db: ArchiveDb, changes: Partial<Settings>): Promise<Settings> {
  return write(db, ['meta'], async (tx) => {
    const store = tx.objectStore('meta');
    const stored = (await store.get(SETTINGS_META))?.value;
    const others = typeof stored === 'object' && stored !== null ? stored : {};
    const settings = parseSettings({ ...others, ...changes });
    await store.put({ name: SETTINGS_META, value: { ...others, ...settings } });
    return settings;
  });
}

/**
 * Turns the pause of one site on or off, as `siteSwitch` names it, keeping the other sites paused.
 * Read and written in one transaction, so two quick switches do not undo each other.
 */
export function pauseSite(db: ArchiveDb, site: string, paused: boolean): Promise<Settings> {
  return write(db, ['meta'], async (tx) => {
    const store = tx.objectStore('meta');
    const stored = (await store.get(SETTINGS_META))?.value;
    const others = typeof stored === 'object' && stored !== null ? stored : {};
    const current = parseSettings(stored);
    const pausedSites = paused ? [...new Set([...current.pausedSites, site])] : current.pausedSites.filter((name) => name !== site);
    const settings = parseSettings({ ...others, ...current, pausedSites });
    await store.put({ name: SETTINGS_META, value: { ...others, ...settings } });
    return settings;
  });
}
