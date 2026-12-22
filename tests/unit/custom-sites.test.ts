// The custom sites in the archive (src/db/sites.ts) and the settings that pause them
// (src/db/settings.ts), on fake-indexeddb: what "Track this site", the Settings page and live
// tracking read and write (PLAN.md task 6.3).

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { SETTINGS_META } from '../../src/core/settings';
import { openArchive, read, write, type ArchiveDb } from '../../src/db/index';
import { recordVisits } from '../../src/db/record';
import { loadSettings, loadTracking, pauseSite, saveSettings } from '../../src/db/settings';
import { addCustomSite, CUSTOM_SITES_META, loadCustomSites, pagesOfSite, removeCustomSite } from '../../src/db/sites';

const T0 = Date.UTC(2026, 11, 20, 9);
let counter = 0;
const open: ArchiveDb[] = [];

async function archive(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `custom-sites-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

describe('addCustomSite', () => {
  it('stores the host of whatever address it is given, once', async () => {
    const db = await archive();
    expect(await addCustomSite(db, 'https://www.Ricettario.example/pane/?x=1')).toEqual({ host: 'ricettario.example', added: true });
    expect(await addCustomSite(db, 'ricettario.example')).toEqual({ host: 'ricettario.example', added: false });
    expect(await addCustomSite(db, 'blog.example:8080')).toEqual({ host: 'blog.example:8080', added: true });
    expect(await loadCustomSites(db)).toEqual([{ host: 'ricettario.example' }, { host: 'blog.example:8080' }]);
  });

  it('refuses a default site and what names no host, and writes nothing', async () => {
    const db = await archive();
    for (const input of ['it.wikipedia.org', 'https://www.treccani.it/enciclopedia/', 'ilpost.it', '', 'ftp://files.example', 'not a host']) {
      expect(await addCustomSite(db, input)).toBeNull();
    }
    expect(await read(db, ['meta'], (tx) => tx.objectStore('meta').get(CUSTOM_SITES_META))).toBeUndefined();
  });

  it('keeps entries this version cannot read, which a later version may have written', async () => {
    const db = await archive();
    const later = { host: 'future.example', kind: 'feed' };
    await write(db, ['meta'], (tx) => tx.objectStore('meta').put({ name: CUSTOM_SITES_META, value: [later, 'garbage'] }));
    await addCustomSite(db, 'ricettario.example');
    expect((await read(db, ['meta'], (tx) => tx.objectStore('meta').get(CUSTOM_SITES_META)))?.value).toEqual([later, 'garbage', { host: 'ricettario.example' }]);
  });
});

describe('removeCustomSite', () => {
  it('removes the site and its pause, and leaves the other sites and settings', async () => {
    const db = await archive();
    await addCustomSite(db, 'ricettario.example');
    await addCustomSite(db, 'blog.example');
    await saveSettings(db, { lookups: false });
    await pauseSite(db, 'ricettario.example', true);
    await pauseSite(db, 'treccani', true);
    expect(await removeCustomSite(db, 'ricettario.example')).toBe(true);
    expect(await loadCustomSites(db)).toEqual([{ host: 'blog.example' }]);
    expect(await loadSettings(db)).toMatchObject({ pausedSites: ['treccani'], lookups: false });
    expect(await removeCustomSite(db, 'ricettario.example')).toBe(false);
  });

  it('keeps fields of the settings this version does not know', async () => {
    const db = await archive();
    await write(db, ['meta'], (tx) => tx.objectStore('meta').put({ name: SETTINGS_META, value: { pausedSites: ['ricettario.example'], theme: 'sepia' } }));
    await addCustomSite(db, 'ricettario.example');
    await removeCustomSite(db, 'ricettario.example');
    expect((await read(db, ['meta'], (tx) => tx.objectStore('meta').get(SETTINGS_META)))?.value).toMatchObject({ pausedSites: [], theme: 'sepia' });
  });
});

describe('pauseSite and loadTracking', () => {
  it('turns one site off and on, keeping the others, and reads settings and sites together', async () => {
    const db = await archive();
    await addCustomSite(db, 'ricettario.example');
    await pauseSite(db, 'wikipedia', true);
    await pauseSite(db, 'ricettario.example', true);
    await pauseSite(db, 'wikipedia', true);
    expect((await loadSettings(db)).pausedSites).toEqual(['wikipedia', 'ricettario.example']);
    await pauseSite(db, 'wikipedia', false);
    expect(await loadTracking(db)).toEqual({
      settings: { paused: false, pausedSites: ['ricettario.example'], topUp: true, lookups: true },
      custom: [{ host: 'ricettario.example' }],
    });
  });
});

describe('pagesOfSite', () => {
  it('finds the pages of a site and of its subdomains, and leaves those another registered site answers for', async () => {
    const db = await archive();
    const custom = [{ host: 'cucina.ricettario.example' }, { host: 'ricettario.example' }, { host: 'blog.example' }];
    await recordVisits(
      db,
      [
        { url: 'https://www.ricettario.example/pane/', time: T0, how: 'typed', source: 'manual' },
        { url: 'https://dolci.ricettario.example/torta/', time: T0 + 10_000, how: 'typed', source: 'manual' },
        { url: 'https://cucina.ricettario.example/sugo/', time: T0 + 20_000, how: 'typed', source: 'manual' },
        { url: 'https://blog.example/post/', time: T0 + 30_000, how: 'typed', source: 'manual' },
        { url: 'https://it.wikipedia.org/wiki/Pane', time: T0 + 40_000, how: 'typed', source: 'manual' },
      ],
      { custom },
    );
    const keys = (await pagesOfSite(db, 'ricettario.example', custom)).map((page) => page.key).sort();
    expect(keys).toEqual(['web:dolci.ricettario.example/torta/', 'web:ricettario.example/pane/']);
    expect((await pagesOfSite(db, 'cucina.ricettario.example', custom)).map((page) => page.key)).toEqual(['web:cucina.ricettario.example/sugo/']);
    // A site no longer in the registry still finds its own pages.
    expect((await pagesOfSite(db, 'blog.example', [])).map((page) => page.key)).toEqual(['web:blog.example/post/']);
  });
});
