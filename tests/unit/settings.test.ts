// The owner's settings: read whatever is stored, and saved without losing fields this version
// does not know (src/core/settings.ts, src/db/settings.ts on fake-indexeddb).

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, parseSettings, SETTINGS_META } from '../../src/core/settings';
import { openArchive, read, write, type ArchiveDb } from '../../src/db/index';
import { loadSettings, saveSettings } from '../../src/db/settings';

let counter = 0;
const open: ArchiveDb[] = [];

async function fresh(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `settings-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

describe('parseSettings', () => {
  it('gives the defaults for anything that is not a settings record', () => {
    for (const value of [undefined, null, 3, 'paused', []]) expect(parseSettings(value)).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps each valid field and defaults each invalid one', () => {
    expect(parseSettings({ paused: true, pausedSites: ['treccani', 7, 'treccani', 'example.org'], topUp: false, lookups: false })).toEqual({
      paused: true,
      pausedSites: ['treccani', 'example.org'],
      topUp: false,
      lookups: false,
    });
    expect(parseSettings({ paused: 'yes', pausedSites: 'treccani', topUp: 0, lookups: 0 })).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps the top-up on unless it was turned off', () => {
    expect(DEFAULT_SETTINGS.topUp).toBe(true);
    for (const topUp of [undefined, null, 'false', 0, true]) expect(parseSettings({ topUp }).topUp).toBe(true);
    expect(parseSettings({ topUp: false }).topUp).toBe(false);
  });

  it('keeps online lookups on unless they were turned off, as the owner chose (D5)', () => {
    expect(DEFAULT_SETTINGS.lookups).toBe(true);
    for (const lookups of [undefined, null, 'false', 0, true]) expect(parseSettings({ lookups }).lookups).toBe(true);
    expect(parseSettings({ lookups: false }).lookups).toBe(false);
  });
});

describe('loadSettings and saveSettings', () => {
  it('start from the defaults: tracking is on for every site', async () => {
    expect(await loadSettings(await fresh())).toEqual(DEFAULT_SETTINGS);
  });

  it('save a change, keep the other settings, and keep fields a later version wrote', async () => {
    const db = await fresh();
    await write(db, ['meta'], (tx) => tx.objectStore('meta').put({ name: SETTINGS_META, value: { theme: 'dark', pausedSites: ['ilpost'] } }));
    expect(await saveSettings(db, { paused: true })).toEqual({ paused: true, pausedSites: ['ilpost'], topUp: true, lookups: true });
    expect(await loadSettings(db)).toEqual({ paused: true, pausedSites: ['ilpost'], topUp: true, lookups: true });
    const stored = await read(db, ['meta'], (tx) => tx.objectStore('meta').get(SETTINGS_META));
    expect(stored?.value).toEqual({ theme: 'dark', paused: true, pausedSites: ['ilpost'], topUp: true, lookups: true });
    await saveSettings(db, { topUp: false, lookups: false });
    expect(await loadSettings(db)).toEqual({ paused: true, pausedSites: ['ilpost'], topUp: false, lookups: false });
    await saveSettings(db, { paused: false, pausedSites: [], topUp: true, lookups: true });
    expect(await loadSettings(db)).toEqual(DEFAULT_SETTINGS);
  });
});
