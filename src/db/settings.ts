// The owner's settings in the `meta` store (see `src/core/settings.ts`).

import { parseSettings, SETTINGS_META, type Settings } from '../core/settings';
import { read, write, type ArchiveDb } from './index';

/** The settings; their defaults when none were saved. */
export async function loadSettings(db: ArchiveDb): Promise<Settings> {
  const record = await read(db, ['meta'], (tx) => tx.objectStore('meta').get(SETTINGS_META));
  return parseSettings(record?.value);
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
