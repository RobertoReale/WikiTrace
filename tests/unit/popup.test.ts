// The popup's decisions and reads (src/ui/popup/state.ts and load.ts) and the toolbar's state
// (src/core/toolbar.ts), in Node and on fake-indexeddb. The end-to-end tests
// (tests/e2e/popup.spec.ts) open the built popup over real tabs.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import type { Tracking } from '../../src/core/navigation';
import { DEFAULT_SETTINGS } from '../../src/core/settings';
import { FIRST_VISIT_BADGE_MS, toolbarState } from '../../src/core/toolbar';
import { topicName } from '../../src/core/topics';
import { openArchive, read, write, type ArchiveDb } from '../../src/db/index';
import { mergePages, recordVisits } from '../../src/db/record';
import { saveSettings } from '../../src/db/settings';
import { addCustomSite } from '../../src/db/sites';
import { addToReading, graphTopic, readPopup, RECENT_VISITS } from '../../src/ui/popup/load';
import { tabState } from '../../src/ui/popup/state';
import { CACHE_FORMAT, CACHE_NAME } from '../../src/worker/cache';

const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const REDIRECT = 'https://it.wikipedia.org/wiki/Teoria_del_calore';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';
const TRECCANI = 'https://www.treccani.it/enciclopedia/entropia/';
const PANE = 'https://www.ricettario.example/pane/';
const T0 = Date.UTC(2026, 11, 1, 9);
const HOUR = 60 * 60 * 1000;

const tracking = (changes: Partial<Tracking['settings']> = {}, custom: Tracking['custom'] = []): Tracking => ({ settings: { ...DEFAULT_SETTINGS, ...changes }, custom });

let counter = 0;
const open: ArchiveDb[] = [];

async function archive(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `popup-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

describe('toolbarState', () => {
  it('flashes a tick for a first visit, and shows the revisit icon and a short count for a revisit', () => {
    expect(toolbarState(1)).toEqual({ revisit: false, badge: '✓', badgeFor: FIRST_VISIT_BADGE_MS });
    expect(toolbarState(2)).toEqual({ revisit: true, badge: '2' });
    expect(toolbarState(99)).toEqual({ revisit: true, badge: '99' });
    expect(toolbarState(100)).toEqual({ revisit: true, badge: '99+' });
    for (const none of [null, 0, -1, Number.NaN]) expect(toolbarState(none)).toEqual({ revisit: false, badge: '' });
  });
});

describe('tabState', () => {
  it('tells a browser page, a site no one tracks and a tracked page apart', () => {
    for (const url of [undefined, 'chrome://newtab/', 'about:blank', 'chrome-extension://abc/dashboard.html', 'file:///C:/notes.txt']) {
      expect(tabState(url, tracking())).toEqual({ kind: 'browser' });
    }
    expect(tabState(PANE, tracking())).toEqual({ kind: 'untracked', host: 'ricettario.example' });
    // The Wikipedia portal is no page of an edition, and no custom site can take it.
    expect(tabState('https://www.wikipedia.org/', tracking())).toEqual({ kind: 'untracked', host: null });
    expect(tabState(ENTROPIA, tracking())).toMatchObject({ kind: 'tracked', site: 'wikipedia', siteName: 'Wikipedia', paused: null, identity: { key: 'wiki:it:Entropia' } });
    expect(tabState(PANE, tracking({}, [{ host: 'ricettario.example' }]))).toMatchObject({
      kind: 'tracked',
      site: 'ricettario.example',
      siteName: 'ricettario.example',
      identity: { key: 'web:ricettario.example/pane/' },
    });
  });

  it('says why a tracked page is not recorded: everything paused, or its site', () => {
    expect(tabState(ENTROPIA, tracking({ paused: true }))).toMatchObject({ kind: 'tracked', paused: 'all' });
    expect(tabState(ENTROPIA, tracking({ pausedSites: ['wikipedia'] }))).toMatchObject({ kind: 'tracked', paused: 'site' });
    expect(tabState(TRECCANI, tracking({ pausedSites: ['wikipedia'] }))).toMatchObject({ kind: 'tracked', siteName: 'Treccani', paused: null });
    expect(tabState(PANE, tracking({ pausedSites: ['ricettario.example'] }, [{ host: 'ricettario.example' }]))).toMatchObject({ paused: 'site' });
  });
});

describe('readPopup', () => {
  it('reads a page through its aliases: its count, dates and newest visits first', async () => {
    const db = await archive();
    const times = Array.from({ length: RECENT_VISITS + 2 }, (_, i) => T0 + i * HOUR);
    await recordVisits(db, times.slice(0, 3).map((time) => ({ url: REDIRECT, time, how: 'typed' as const, source: 'live' as const })));
    await recordVisits(db, times.slice(3).map((time) => ({ url: CALORE, time, how: 'link' as const, source: 'live' as const })));
    await mergePages(db, 'wiki:it:Teoria del calore', 'wiki:it:Calore');

    const popup = await readPopup(db, REDIRECT);
    expect(popup.state).toMatchObject({ kind: 'tracked', identity: { key: 'wiki:it:Teoria del calore' } });
    expect(popup.page).toMatchObject({ key: 'wiki:it:Calore', title: 'Calore', url: CALORE, kind: 'article', visits: times.length, firstVisit: T0, subject: 'wiki:it:Calore' });
    expect(popup.page?.lastVisit).toBe(times.at(-1));
    expect(popup.page?.recent).toEqual([...times].reverse().slice(0, RECENT_VISITS));
    expect(popup.reading).toBe(false);
  });

  it('gives no page for a page not recorded, and nothing to read for a browser page or an untracked site', async () => {
    const db = await archive();
    await saveSettings(db, { pausedSites: ['wikipedia'] });
    expect(await readPopup(db, ENTROPIA)).toMatchObject({ state: { kind: 'tracked', paused: 'site' }, page: null, reading: false });
    expect(await readPopup(db, 'chrome://newtab/')).toMatchObject({ state: { kind: 'browser' }, page: null });
    expect(await readPopup(db, PANE)).toMatchObject({ state: { kind: 'untracked', host: 'ricettario.example' }, page: null });
    await addCustomSite(db, PANE);
    expect(await readPopup(db, PANE)).toMatchObject({ state: { kind: 'tracked', site: 'ricettario.example' }, page: null });
  });

  it('gives the topic the page alone gives, the owner’s first, and its Wikidata item as the subject', async () => {
    const db = await archive();
    await recordVisits(db, [{ url: ENTROPIA, time: T0, how: 'typed', source: 'live' }]);
    expect((await readPopup(db, ENTROPIA)).page?.topic).toBeUndefined();
    await write(db, ['facts'], (tx) =>
      tx.objectStore('facts').put({ key: 'wiki:it:Entropia', qid: 'Q130868', rawTopics: { 'STEM.Physics': 0.9 }, categories: [], tags: [], concepts: [], linkHashes: new Float64Array(), titleHashes: new Float64Array(), status: 'done', fetchedAt: T0, version: 1 }),
    );
    expect((await readPopup(db, ENTROPIA)).page).toMatchObject({ subject: 'Q130868', topic: { topic: 'science', reason: 'own' } });
    await write(db, ['overrides'], (tx) => tx.objectStore('overrides').put({ key: 'wiki:it:Entropia', topic: 'thought' }));
    expect((await readPopup(db, ENTROPIA)).page?.topic).toEqual({ topic: 'thought', reason: 'override' });
  });

  it('falls back on the topic the last graph of this version gave the page', async () => {
    const db = await archive();
    const pageTopics = new Map([['wiki:it:Entropia', { topic: 'science', reason: 'neighbours' }]]);
    await write(db, ['derived'], (tx) => tx.objectStore('derived').put({ name: CACHE_NAME, value: { format: CACHE_FORMAT, clustering: { pageTopics } } }));
    expect(await graphTopic(db, 'wiki:it:Entropia')).toEqual({ topic: 'science', reason: 'neighbours' });
    expect(await graphTopic(db, 'wiki:it:Calore')).toBeUndefined();
    await write(db, ['derived'], (tx) => tx.objectStore('derived').put({ name: CACHE_NAME, value: { format: CACHE_FORMAT - 1, clustering: { pageTopics } } }));
    expect(await graphTopic(db, 'wiki:it:Entropia')).toBeUndefined();
  });
});

describe('addToReading', () => {
  it('saves the page once, with its topic as the category, and the popup then knows', async () => {
    const db = await archive();
    await recordVisits(db, [{ url: ENTROPIA, time: T0, how: 'typed', source: 'live' }]);
    const entry = { key: 'wiki:it:Entropia', title: 'Entropia', url: ENTROPIA, topic: { topic: 'science' as const, reason: 'own' as const } };
    expect(await addToReading(db, entry, T0 + HOUR)).toBe(true);
    expect(await addToReading(db, { ...entry, title: 'Other' }, T0 + 2 * HOUR)).toBe(false);
    expect(await read(db, ['reading'], (tx) => tx.objectStore('reading').getAll())).toEqual([
      { key: 'wiki:it:Entropia', title: 'Entropia', url: ENTROPIA, category: topicName('science'), savedAt: T0 + HOUR },
    ]);
    expect((await readPopup(db, ENTROPIA)).reading).toBe(true);
    // A page with no topic yet has an empty category.
    expect(await addToReading(db, { key: 'wiki:it:Calore', title: 'Calore', url: CALORE }, T0)).toBe(true);
    expect((await read(db, ['reading'], (tx) => tx.objectStore('reading').get('wiki:it:Calore')))?.category).toBe('');
  });
});
