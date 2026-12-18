// The dashboard's logic that needs no page: which tab an address names, and the counts of pages
// and visits per site read from an archive on fake-indexeddb.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { openArchive, type ArchiveDb } from '../../src/db/index';
import { recordVisits, type VisitInput } from '../../src/db/record';
import { countBySite, tally } from '../../src/ui/counts';
import { DEFAULT_TAB, hrefOf, TABS, tabOf } from '../../src/ui/router';

describe('tabOf', () => {
  it('reads every tab from its own address', () => {
    for (const tab of TABS) expect(tabOf(hrefOf(tab.id))).toBe(tab.id);
  });

  it('leaves what follows the tab to the tab', () => {
    expect(tabOf('#/library/wiki:it:Roma')).toBe('library');
    expect(tabOf('#/explore?cluster=3')).toBe('explore');
  });

  it('names no tab for an empty, unknown or malformed hash, and Map opens first', () => {
    for (const hash of ['', '#', '#/', '#library', '#/Library', '#/libraryx', '#/nowhere']) expect(tabOf(hash)).toBeNull();
    expect(DEFAULT_TAB).toBe('map');
  });
});

describe('the counts per site', () => {
  it('count pages and add up their visits, in the registry order with custom sites last', () => {
    expect(
      tally([
        { site: 'custom', visitCount: 1 },
        { site: 'treccani', visitCount: 2 },
        { site: 'wikipedia', visitCount: 3 },
        { site: 'wikipedia', visitCount: 1 },
      ]),
    ).toEqual([
      { site: 'wikipedia', name: 'Wikipedia', pages: 2, visits: 4 },
      { site: 'treccani', name: 'Treccani', pages: 1, visits: 2 },
      { site: 'custom', name: 'Other sites', pages: 1, visits: 1 },
    ]);
    expect(tally([])).toEqual([]);
  });

  let db: ArchiveDb | undefined;
  afterEach(() => {
    db?.close();
  });

  it('read from the archive as recordVisits left it, a repeated visit counted once', async () => {
    db = await openArchive({ name: 'dashboard-counts' });
    expect(await countBySite(db)).toEqual([]);
    const visit = (url: string, time: number): VisitInput => ({ url, time, how: 'typed', source: 'live' });
    await recordVisits(db, [
      visit('https://it.wikipedia.org/wiki/Entropia', 1_000_000),
      // Within 2 seconds of the one before: the same visit.
      visit('https://it.wikipedia.org/wiki/Entropia', 1_001_000),
      visit('https://it.wikipedia.org/wiki/Entropia', 2_000_000),
      visit('https://en.wikipedia.org/wiki/Entropy', 1_000_000),
      visit('https://www.ilpost.it/2026/12/01/entropia/', 1_000_000),
    ]);
    expect(await countBySite(db)).toEqual([
      { site: 'wikipedia', name: 'Wikipedia', pages: 2, visits: 3 },
      { site: 'ilpost', name: 'Il Post', pages: 1, visits: 1 },
    ]);
  });
});
