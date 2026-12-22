// The reading list (PLAN.md task 6.4): its writes (src/db/reading.ts), whether an entry has been
// read (src/ui/reading/load.ts), and its search, filters and sort (src/ui/reading/list.ts), in
// Node and on fake-indexeddb. The end-to-end tests (tests/e2e/reading.spec.ts) drive the tab.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import type { ReadingEntry } from '../../src/core/types';
import { openArchive, read, write, type ArchiveDb } from '../../src/db/index';
import { addressKey, addToReading, markRead, markUnread, readingKeys, removeFromReading, restoreReading, setReadingCategory } from '../../src/db/reading';
import { mergePages, recordVisits, removePage } from '../../src/db/record';
import { addCustomSite } from '../../src/db/sites';
import { filterItems, itemOf, NO_FILTERS, readSince, readStateOf, siteOf, sortItems, valuesOf, type ReadingItem } from '../../src/ui/reading/list';
import { loadReading } from '../../src/ui/reading/load';
import { readPopup } from '../../src/ui/popup/load';

const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const ENTROPIA_MOBILE = 'https://it.m.wikipedia.org/wiki/Entropia';
const REDIRECT = 'https://it.wikipedia.org/wiki/Teoria_del_calore';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';
const TRECCANI = 'https://www.treccani.it/enciclopedia/entropia/';
const PANE = 'https://www.ricettario.example/pane/';
const T0 = Date.UTC(2026, 11, 1, 9);
const HOUR = 60 * 60 * 1000;

let counter = 0;
const open: ArchiveDb[] = [];

async function archive(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `reading-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

const all = (db: ArchiveDb): Promise<ReadingEntry[]> => read(db, ['reading'], (tx) => tx.objectStore('reading').getAll());

async function visit(db: ArchiveDb, url: string, time: number): Promise<void> {
  await recordVisits(db, [{ url, time, how: 'typed', source: 'live' }], { custom: [{ host: 'ricettario.example' }] });
}

async function states(db: ArchiveDb): Promise<Record<string, ReadingItem['read']>> {
  return Object.fromEntries((await loadReading(db)).map((item) => [item.key, item.read]));
}

describe('saving to the reading list', () => {
  it('keeps a page of a tracked site under its page key and any other web page under its address', async () => {
    const db = await archive();
    expect(await addToReading(db, { key: 'wiki:it:Entropia', url: ENTROPIA, title: 'Entropia', category: ' Fisica ' }, { now: T0 })).toBe(true);
    expect(await addToReading(db, { url: `${PANE}#impasto`, title: 'Pane', category: '' }, { now: T0 + 1 })).toBe(true);
    expect(await addToReading(db, { url: 'chrome://newtab/', title: 'New tab', category: '' })).toBe(false);
    expect(await all(db)).toEqual([
      { key: PANE, url: `${PANE}#impasto`, title: 'Pane', category: '', savedAt: T0 + 1 },
      { key: 'wiki:it:Entropia', url: ENTROPIA, title: 'Entropia', category: 'Fisica', savedAt: T0 },
    ]);
  });

  it('adds no duplicate: the same page by another address, a fragment, or saved before its site was tracked', async () => {
    const db = await archive();
    expect(await addToReading(db, { url: ENTROPIA, title: 'Entropia', category: '' }, { now: T0 })).toBe(true);
    expect(await addToReading(db, { url: ENTROPIA_MOBILE, title: 'Entropia (mobile)', category: '' }, { now: T0 + 1 })).toBe(false);
    expect(await addToReading(db, { key: 'wiki:it:Entropia', url: `${ENTROPIA}#Storia`, title: 'Entropia', category: '' }, { now: T0 + 2 })).toBe(false);
    expect(await addToReading(db, { url: PANE, title: 'Pane', category: '' }, { now: T0 + 3 })).toBe(true);
    expect(await addToReading(db, { url: `${PANE}#forno`, title: 'Pane', category: '' }, { now: T0 + 4 })).toBe(false);
    // The site tracked since: the page has a key now, and the entry saved by address still counts.
    const custom = [{ host: 'ricettario.example' }];
    expect(readingKeys(PANE, undefined, custom)).toEqual(['web:ricettario.example/pane/', PANE]);
    expect(await addToReading(db, { url: PANE, title: 'Pane', category: '' }, { custom, now: T0 + 5 })).toBe(false);
    expect((await all(db)).map((entry) => [entry.key, entry.savedAt])).toEqual([
      [PANE, T0 + 3],
      ['wiki:it:Entropia', T0],
    ]);
  });

  it('is known to the popup on a page of no tracked site, and after the site is tracked', async () => {
    const db = await archive();
    expect((await readPopup(db, PANE)).reading).toBe(false);
    await addToReading(db, { url: PANE, title: 'Pane', category: '' }, { now: T0 });
    expect(await readPopup(db, `${PANE}#forno`)).toMatchObject({ state: { kind: 'untracked' }, reading: true });
    await addCustomSite(db, 'ricettario.example');
    expect(await readPopup(db, PANE)).toMatchObject({ state: { kind: 'tracked' }, reading: true });
    expect((await readPopup(db, 'chrome://newtab/')).reading).toBe(false);
  });

  it('removes entries and puts them back with Undo, unless the page was saved again meanwhile', async () => {
    const db = await archive();
    await addToReading(db, { url: ENTROPIA, title: 'Entropia', category: 'Fisica' }, { now: T0 });
    await addToReading(db, { url: CALORE, title: 'Calore', category: '' }, { now: T0 + 1 });
    await markRead(db, 'wiki:it:Entropia', T0 + 2);
    const removed = await removeFromReading(db, ['wiki:it:Entropia', 'wiki:it:Calore', 'wiki:it:Nessuna']);
    expect(removed.map((entry) => entry.key)).toEqual(['wiki:it:Entropia', 'wiki:it:Calore']);
    expect(await all(db)).toEqual([]);
    await addToReading(db, { url: CALORE, title: 'Calore di nuovo', category: '' }, { now: T0 + 3 });
    expect(await restoreReading(db, removed)).toBe(1);
    expect(await all(db)).toEqual([
      { key: 'wiki:it:Calore', url: CALORE, title: 'Calore di nuovo', category: '', savedAt: T0 + 3 },
      { key: 'wiki:it:Entropia', url: ENTROPIA, title: 'Entropia', category: 'Fisica', savedAt: T0, readAt: T0 + 2 },
    ]);
  });

  it('marks read and unread by hand, and changes the category, touching no page', async () => {
    const db = await archive();
    await addToReading(db, { url: TRECCANI, title: 'Entropia', category: '' }, { now: T0 });
    expect(await markRead(db, 'treccani:enciclopedia/entropia', T0 + HOUR)).toBe(true);
    expect((await all(db))[0]).toMatchObject({ readAt: T0 + HOUR });
    expect(await markUnread(db, 'treccani:enciclopedia/entropia', T0 + 2 * HOUR)).toBe(true);
    const [entry] = await all(db);
    expect(entry).toMatchObject({ unreadAt: T0 + 2 * HOUR });
    expect(entry?.readAt).toBeUndefined();
    expect(await setReadingCategory(db, 'treccani:enciclopedia/entropia', '  Da leggere ')).toBe(true);
    expect((await all(db))[0]?.category).toBe('Da leggere');
    expect(await markRead(db, 'treccani:enciclopedia/nessuna')).toBe(false);
    // Version 1 marked an entry read by inventing a Wikipedia page record; here no page is written.
    expect(await read(db, ['pages'], (tx) => tx.objectStore('pages').count())).toBe(0);
  });
});

describe('whether an entry has been read', () => {
  it('is read by itself once its page is visited after it was saved, not by a visit before', async () => {
    const db = await archive();
    await visit(db, ENTROPIA, T0);
    await addToReading(db, { url: ENTROPIA, title: 'Entropia', category: '' }, { now: T0 + HOUR });
    await addToReading(db, { url: CALORE, title: 'Calore', category: '' }, { now: T0 + HOUR });
    expect(await states(db)).toEqual({ 'wiki:it:Entropia': null, 'wiki:it:Calore': null });
    await visit(db, CALORE, T0 + 2 * HOUR);
    await visit(db, CALORE, T0 + 3 * HOUR);
    await visit(db, ENTROPIA_MOBILE, T0 + 4 * HOUR);
    // The first visit after saving is the moment it was read.
    expect(await states(db)).toEqual({
      'wiki:it:Entropia': { at: T0 + 4 * HOUR, by: 'visit' },
      'wiki:it:Calore': { at: T0 + 2 * HOUR, by: 'visit' },
    });
  });

  it('is unread again when marked so, until a later visit; a hand mark wins', async () => {
    const db = await archive();
    await addToReading(db, { url: ENTROPIA, title: 'Entropia', category: '' }, { now: T0 });
    await visit(db, ENTROPIA, T0 + HOUR);
    await markUnread(db, 'wiki:it:Entropia', T0 + 2 * HOUR);
    expect(await states(db)).toEqual({ 'wiki:it:Entropia': null });
    await visit(db, ENTROPIA, T0 + 3 * HOUR);
    expect(await states(db)).toEqual({ 'wiki:it:Entropia': { at: T0 + 3 * HOUR, by: 'visit' } });
    await markRead(db, 'wiki:it:Entropia', T0 + 4 * HOUR);
    expect(await states(db)).toEqual({ 'wiki:it:Entropia': { at: T0 + 4 * HOUR, by: 'hand' } });
  });

  it('follows the page through a redirect, and finds the visits of a site tracked after the entry was saved', async () => {
    const db = await archive();
    await addToReading(db, { url: REDIRECT, title: 'Teoria del calore', category: '' }, { now: T0 });
    await addToReading(db, { url: PANE, title: 'Pane', category: 'Ricette' }, { now: T0 });
    await mergePages(db, 'wiki:it:Teoria del calore', 'wiki:it:Calore');
    await visit(db, CALORE, T0 + HOUR);
    await addCustomSite(db, 'ricettario.example');
    await visit(db, PANE, T0 + 2 * HOUR);
    const items = await loadReading(db);
    expect(items.map((item) => [item.key, item.site, item.read])).toEqual([
      [PANE, 'ricettario.example', { at: T0 + 2 * HOUR, by: 'visit' }],
      ['wiki:it:Calore', 'Wikipedia', { at: T0 + HOUR, by: 'visit' }],
    ]);
  });

  it('stays unread when its page was removed, and on a site no one tracks', async () => {
    const db = await archive();
    await addToReading(db, { url: ENTROPIA, title: 'Entropia', category: '' }, { now: T0 });
    await addToReading(db, { url: 'https://example.org/articolo', title: 'Articolo', category: '' }, { now: T0 });
    await visit(db, ENTROPIA, T0 + HOUR);
    await removePage(db, 'wiki:it:Entropia', T0 + 2 * HOUR);
    expect(await states(db)).toEqual({ 'https://example.org/articolo': null, 'wiki:it:Entropia': null });
  });

  it('is worked out from the entry alone when there are no visits', () => {
    expect(readSince({ savedAt: T0 })).toBe(T0);
    expect(readSince({ savedAt: T0, unreadAt: T0 + 1 })).toBe(T0 + 1);
    expect(readStateOf({}, undefined)).toBeNull();
    expect(readStateOf({}, T0)).toEqual({ at: T0, by: 'visit' });
    expect(readStateOf({ readAt: T0 + 5 }, T0)).toEqual({ at: T0 + 5, by: 'hand' });
  });
});

describe('search, filters and sort', () => {
  const entry = (key: string, title: string, url: string, category: string, savedAt: number): ReadingEntry => ({ key, title, url, category, savedAt });
  const items: ReadingItem[] = [
    itemOf(entry('wiki:it:Entropia', 'Entropìa', ENTROPIA, 'Fisica', T0 + 3), siteOf(ENTROPIA), null),
    itemOf(entry('treccani:enciclopedia/entropia', 'Entropia (Treccani)', TRECCANI, '', T0 + 1), siteOf(TRECCANI), { at: T0 + 9, by: 'hand' }),
    itemOf(entry(PANE, 'Pane casereccio', PANE, 'Ricette', T0 + 2), siteOf(PANE), null),
    itemOf(entry('wiki:it:Calore', 'calore', CALORE, 'Fisica', T0 + 4), siteOf(CALORE), { at: T0 + 8, by: 'visit' }),
  ];
  const keys = (list: readonly ReadingItem[]): string[] => list.map((item) => item.key);

  it('names the site of any address', () => {
    expect([siteOf(ENTROPIA), siteOf(TRECCANI), siteOf(PANE), siteOf(PANE, [{ host: 'ricettario.example' }]), siteOf('https://www.wikipedia.org/')]).toEqual([
      'Wikipedia',
      'Treccani',
      'ricettario.example',
      'ricettario.example',
      'www.wikipedia.org',
    ]);
    expect(addressKey('ftp://example.org/x')).toBeNull();
    expect(addressKey('https://example.org/a?b=1#c')).toBe('https://example.org/a?b=1');
  });

  it('searches titles, categories, sites and addresses without accents or capitals', () => {
    expect(keys(filterItems(items, { ...NO_FILTERS, query: 'ENTROPIA' }))).toEqual(['wiki:it:Entropia', 'treccani:enciclopedia/entropia']);
    expect(keys(filterItems(items, { ...NO_FILTERS, query: 'fisica calore' }))).toEqual(['wiki:it:Calore']);
    expect(keys(filterItems(items, { ...NO_FILTERS, query: 'ricettario' }))).toEqual([PANE]);
    expect(keys(filterItems(items, { ...NO_FILTERS, query: 'treccani' }))).toEqual(['treccani:enciclopedia/entropia']);
  });

  it('filters by category, the empty one included, by site and by whether read', () => {
    expect(keys(filterItems(items, { ...NO_FILTERS, category: 'Fisica' }))).toEqual(['wiki:it:Entropia', 'wiki:it:Calore']);
    expect(keys(filterItems(items, { ...NO_FILTERS, category: '' }))).toEqual(['treccani:enciclopedia/entropia']);
    expect(keys(filterItems(items, { ...NO_FILTERS, site: 'Wikipedia' }))).toEqual(['wiki:it:Entropia', 'wiki:it:Calore']);
    expect(keys(filterItems(items, { ...NO_FILTERS, status: 'unread' }))).toEqual(['wiki:it:Entropia', PANE]);
    expect(keys(filterItems(items, { ...NO_FILTERS, status: 'read', site: 'Wikipedia' }))).toEqual(['wiki:it:Calore']);
  });

  it('sorts by date saved either way, title, site and category, the empty category last', () => {
    expect(keys(sortItems(items, 'newest'))).toEqual(['wiki:it:Calore', 'wiki:it:Entropia', PANE, 'treccani:enciclopedia/entropia']);
    expect(keys(sortItems(items, 'oldest'))).toEqual(['treccani:enciclopedia/entropia', PANE, 'wiki:it:Entropia', 'wiki:it:Calore']);
    expect(keys(sortItems(items, 'title'))).toEqual(['wiki:it:Calore', 'wiki:it:Entropia', 'treccani:enciclopedia/entropia', PANE]);
    expect(keys(sortItems(items, 'site'))).toEqual([PANE, 'treccani:enciclopedia/entropia', 'wiki:it:Calore', 'wiki:it:Entropia']);
    expect(keys(sortItems(items, 'category'))).toEqual(['wiki:it:Calore', 'wiki:it:Entropia', PANE, 'treccani:enciclopedia/entropia']);
  });

  it('lists the categories and sites with their counts', () => {
    expect(valuesOf(items, 'category')).toEqual([
      { value: 'Fisica', count: 2 },
      { value: 'Ricette', count: 1 },
      { value: '', count: 1 },
    ]);
    expect(valuesOf(items, 'site').map(({ value }) => value)).toEqual(['ricettario.example', 'Treccani', 'Wikipedia']);
  });
});

// Kept apart so that `write` is seen used: an entry written straight to the store reads as one saved.
describe('entries written by an import', () => {
  it('read like the ones saved from the popup', async () => {
    const db = await archive();
    await write(db, ['reading'], (tx) => tx.objectStore('reading').put({ key: 'wiki:it:Calore', url: CALORE, title: 'Calore', category: 'Da leggere', savedAt: T0 }));
    await visit(db, CALORE, T0 + HOUR);
    expect(await loadReading(db)).toEqual([
      { key: 'wiki:it:Calore', url: CALORE, title: 'Calore', category: 'Da leggere', savedAt: T0, site: 'Wikipedia', read: { at: T0 + HOUR, by: 'visit' }, text: 'calore da leggere wikipedia https://it.wikipedia.org/wiki/calore' },
    ]);
  });
});
