// The Library's logic that needs no page (src/ui/library/, PLAN.md task 6.1): its rows and their
// topics, the search without accents, the filters and the order, which rows the virtualised table
// makes, adding a list of addresses, and removal with Undo, on fake-indexeddb.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { topicName, type PageTopic, type TopicChoice } from '../../src/core/topics';
import type { Facts, Override, Page } from '../../src/core/types';
import { openArchive, read, write, type ArchiveDb } from '../../src/db/index';
import { recordVisits } from '../../src/db/record';
import { addList, parseList } from '../../src/ui/library/add';
import { removePages, undoRemovals } from '../../src/ui/library/remove';
import {
  DEFAULT_SORT,
  filterRows,
  loadGraphTopics,
  NO_FILTERS,
  pagesVisitedIn,
  periodOf,
  rowsOf,
  sortRows,
  type LibraryFilters,
  type LibraryRow,
} from '../../src/ui/library/rows';
import { MAX_RENDERED, ROW_HEIGHT, rowWindow, scrollToShow } from '../../src/ui/library/window';
import { CACHE_FORMAT, CACHE_NAME } from '../../src/worker/cache';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 5, 1, 10, 0, 0);

function page(key: string, changes: Partial<Page> = {}): Page {
  const site = key.startsWith('treccani:') ? 'treccani' : key.startsWith('ilpost:') ? 'ilpost' : 'wikipedia';
  return { key, site, kind: 'article', url: `https://example.org/${key}`, title: key, firstVisit: T0, lastVisit: T0, visitCount: 1, ...changes };
}

function facts(key: string, changes: Partial<Facts> = {}): Facts {
  return {
    key,
    rawTopics: {},
    categories: [],
    tags: [],
    concepts: [],
    linkHashes: new Float64Array(),
    titleHashes: new Float64Array(),
    status: 'done',
    fetchedAt: T0,
    version: 1,
    ...changes,
  };
}

const TOPIC_NAMES = new Map<PageTopic, string>((['arts', 'science', 'history', 'unsorted'] as PageTopic[]).map((topic) => [topic, topicName(topic)]));

function keys(rows: readonly LibraryRow[]): string[] {
  return rows.map((row) => row.key);
}

describe('rowsOf', () => {
  it('names a page as the graph does and folds its title, description and tags for the search', () => {
    const [wiki, treccani] = rowsOf(
      [page('wiki:it:Teoria_dell\'informazione', { title: 'Teoria dell\'informazione - Wikipedia', lang: 'it' }), page('treccani:enciclopedia/entropia', { title: 'entropia - Treccani' })],
      [facts('treccani:enciclopedia/entropia', { title: 'Entropìa', description: 'Grandezza della Termodinamica', tags: ['Fisica Statistica'] })],
      [],
    );
    expect(wiki?.title).toBe('Teoria dell\'informazione');
    expect(wiki?.lang).toBe('it');
    expect(treccani?.title).toBe('Entropìa');
    expect(treccani?.text).toBe('entropia\ngrandezza della termodinamica\nfisica statistica');
  });

  it('gives a page the topic of steps 1 to 4, and the owner\'s override at once', () => {
    const pages = [page('wiki:it:Entropia'), page('treccani:enciclopedia/entropia')];
    const known = [facts('wiki:it:Entropia', { qid: 'Q130', rawTopics: { 'STEM.Physics': 0.9 } }), facts('treccani:enciclopedia/entropia', { qid: 'Q130' })];
    const [wiki, treccani] = rowsOf(pages, known, []);
    expect([wiki?.topic, wiki?.reason]).toEqual(['science', 'own']);
    expect([treccani?.topic, treccani?.reason]).toEqual(['science', 'same-subject']);
    expect(treccani?.subject).toBe('Q130');

    const overrides: Override[] = [{ key: 'treccani:enciclopedia/entropia', topic: 'history' }];
    const [, mine] = rowsOf(pages, known, overrides);
    expect([mine?.topic, mine?.reason]).toEqual(['history', 'override']);
  });

  it('takes from the last graph only the topic found from the neighbours, never an override it may have outlived', () => {
    const graph = new Map<string, TopicChoice>([
      ['wiki:it:Vicina', { topic: 'arts', reason: 'neighbours' }],
      ['wiki:it:Vecchia', { topic: 'history', reason: 'override' }],
    ]);
    const [near, old, none] = rowsOf([page('wiki:it:Vicina'), page('wiki:it:Vecchia'), page('wiki:it:Sola')], [], [], graph);
    expect([near?.topic, near?.reason]).toEqual(['arts', 'neighbours']);
    expect([old?.topic, old?.reason]).toEqual(['unsorted', 'unsorted']);
    expect([none?.topic, none?.reason]).toEqual(['unsorted', 'unsorted']);
    expect(none?.subject).toBe('wiki:it:Sola');
  });

  it('counts version 1\'s visits as the interface does', () => {
    const [row] = rowsOf([page('wiki:it:Roma', { visitCount: 2, v1Visits: 7 })], [], []);
    expect(row?.visits).toBe(7);
  });
});

describe('filterRows', () => {
  const rows = rowsOf(
    [
      page('wiki:it:Entropia', { lastVisit: T0 + 3 * DAY }),
      page('treccani:enciclopedia/entropia', { lastVisit: T0 + 2 * DAY }),
      page('wiki:it:Dante_Alighieri', { lastVisit: T0 + DAY }),
      page('wiki:it:Speciale:Ricerca', { kind: 'other', lastVisit: T0 }),
    ],
    [
      facts('treccani:enciclopedia/entropia', { title: 'Entropìa', description: 'Grandezza fisica', tags: ['Termodinamica'] }),
      facts('wiki:it:Dante_Alighieri', { description: 'Poeta fiorentino', rawTopics: { 'Culture.Literature': 0.8 } }),
    ],
    [],
  );
  const by = (filters: Partial<LibraryFilters>, visited?: ReadonlySet<string>): string[] => keys(filterRows(rows, { ...NO_FILTERS, ...filters }, visited));

  it('lists articles only, unless other pages are asked for', () => {
    expect(by({})).toEqual(['wiki:it:Entropia', 'treccani:enciclopedia/entropia', 'wiki:it:Dante_Alighieri']);
    expect(by({ others: true })).toContain('wiki:it:Speciale:Ricerca');
  });

  it('finds titles without accents or capitals, descriptions and tags, every word anywhere', () => {
    expect(by({ query: 'ENTROPIA' })).toEqual(['wiki:it:Entropia', 'treccani:enciclopedia/entropia']);
    expect(by({ query: 'entropìa' })).toEqual(['wiki:it:Entropia', 'treccani:enciclopedia/entropia']);
    expect(by({ query: 'fiorentino' })).toEqual(['wiki:it:Dante_Alighieri']);
    expect(by({ query: 'termodinamica' })).toEqual(['treccani:enciclopedia/entropia']);
    expect(by({ query: '  fisica   entr ' })).toEqual(['treccani:enciclopedia/entropia']);
    expect(by({ query: 'ricerca' })).toEqual([]);
    expect(by({ query: 'ricerca', others: true })).toEqual(['wiki:it:Speciale:Ricerca']);
  });

  it('filters by site, topic and the pages visited in the period', () => {
    expect(by({ site: 'treccani' })).toEqual(['treccani:enciclopedia/entropia']);
    expect(by({ topic: 'arts' })).toEqual(['wiki:it:Dante_Alighieri']);
    expect(by({ topic: 'unsorted' })).toEqual(['wiki:it:Entropia', 'treccani:enciclopedia/entropia']);
    expect(by({}, new Set(['wiki:it:Dante_Alighieri', 'wiki:it:Speciale:Ricerca']))).toEqual(['wiki:it:Dante_Alighieri']);
  });

  it('reads a period of whole days, the last one included', () => {
    expect(periodOf({})).toBeUndefined();
    const period = periodOf({ from: '2026-06-01', to: '2026-06-02' });
    expect(period?.from).toBe(new Date(2026, 5, 1).getTime());
    expect(period?.to).toBe(new Date(2026, 5, 3).getTime());
    expect(periodOf({ to: '2026-06-02' })?.from).toBe(-Infinity);
    expect(periodOf({ from: '2026-06-01' })?.to).toBe(Infinity);
  });
});

describe('sortRows', () => {
  const rows = rowsOf(
    [
      page('wiki:it:Bari', { lastVisit: T0 + DAY, visitCount: 5 }),
      page('wiki:it:Ancona', { lastVisit: T0 + 2 * DAY, visitCount: 1 }),
      page('treccani:enciclopedia/zara', { lastVisit: T0, visitCount: 5 }),
    ],
    [facts('treccani:enciclopedia/zara', { title: 'Zara' })],
    [],
  );

  it('puts the newest reading first by default', () => {
    expect(keys(sortRows(rows, DEFAULT_SORT, TOPIC_NAMES))).toEqual(['wiki:it:Ancona', 'wiki:it:Bari', 'treccani:enciclopedia/zara']);
  });

  it('sorts by any column, both ways, ties going to the newest reading', () => {
    expect(keys(sortRows(rows, { column: 'title', descending: false }, TOPIC_NAMES))).toEqual(['wiki:it:Ancona', 'wiki:it:Bari', 'treccani:enciclopedia/zara']);
    expect(keys(sortRows(rows, { column: 'title', descending: true }, TOPIC_NAMES))).toEqual(['treccani:enciclopedia/zara', 'wiki:it:Bari', 'wiki:it:Ancona']);
    expect(keys(sortRows(rows, { column: 'visits', descending: true }, TOPIC_NAMES))).toEqual(['wiki:it:Bari', 'treccani:enciclopedia/zara', 'wiki:it:Ancona']);
    expect(keys(sortRows(rows, { column: 'site', descending: false }, TOPIC_NAMES))).toEqual(['treccani:enciclopedia/zara', 'wiki:it:Ancona', 'wiki:it:Bari']);
  });

  it('leaves the rows it was given as they were', () => {
    const before = keys(rows);
    sortRows(rows, { column: 'title', descending: true }, TOPIC_NAMES);
    expect(keys(rows)).toEqual(before);
  });
});

describe('the virtualised window', () => {
  it('makes the rows in view and a few around them, fewer than 100 for any archive or window', () => {
    for (const total of [0, 5, 1_000, 100_000]) {
      for (const height of [0, 300, 900, 4_000, 20_000]) {
        for (const top of [0, 12_345, total * ROW_HEIGHT]) {
          const { start, end } = rowWindow(top, height, total);
          expect(end - start).toBeLessThanOrEqual(MAX_RENDERED);
          expect(start).toBeGreaterThanOrEqual(0);
          expect(end).toBeLessThanOrEqual(total);
        }
      }
    }
    expect(MAX_RENDERED).toBeLessThan(100);
  });

  it('covers the rows in view, and keeps its size at the bottom', () => {
    const { start, end } = rowWindow(100 * ROW_HEIGHT, 10 * ROW_HEIGHT, 1_000);
    expect(start).toBeLessThanOrEqual(100);
    expect(end).toBeGreaterThanOrEqual(110);
    const bottom = rowWindow(1_000 * ROW_HEIGHT, 10 * ROW_HEIGHT, 1_000);
    expect(bottom.end).toBe(1_000);
    expect(bottom.end - bottom.start).toBe(end - start);
  });

  it('scrolls only as far as needed to show a row under the sticky header', () => {
    expect(scrollToShow(5, 0, 480, 34)).toBe(0);
    expect(scrollToShow(20, 0, 480, 34)).toBe(21 * ROW_HEIGHT - 480 + 34);
    expect(scrollToShow(2, 10 * ROW_HEIGHT, 480, 34)).toBe(2 * ROW_HEIGHT);
  });
});

describe('parseList', () => {
  it('recognises pages of the tracked sites, one per line or several on one, with or without a scheme', () => {
    const parsed = parseList(
      [
        'https://it.wikipedia.org/wiki/Entropia',
        '  it.m.wikipedia.org/wiki/Entropia#Storia , <https://www.treccani.it/enciclopedia/entropia/>',
        'https://example.com/nothing not-an-address',
        'https://example.com/nothing',
        '',
      ].join('\n'),
    );
    expect(parsed.pages.map((entry) => entry.key)).toEqual(['wiki:it:Entropia', 'treccani:enciclopedia/entropia']);
    expect(parsed.repeated).toBe(1);
    expect(parsed.unrecognised).toEqual(['https://example.com/nothing', 'not-an-address']);
  });
});

let counter = 0;
const open: ArchiveDb[] = [];

async function fresh(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `library-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

async function pageOf(db: ArchiveDb, key: string): Promise<Page | undefined> {
  return read(db, ['pages'], (tx) => tx.objectStore('pages').get(key));
}

describe('addList', () => {
  it('adds the pages the archive lacks with one manual visit, leaves those it has, and reports the rest', async () => {
    const db = await fresh();
    await recordVisits(db, [{ url: 'https://it.wikipedia.org/wiki/Roma', time: T0, how: 'link', source: 'live' }]);
    const report = await addList(db, 'https://it.wikipedia.org/wiki/Roma\nhttps://it.wikipedia.org/wiki/Entropia\nhttps://example.com/x', T0 + DAY);
    expect(report).toEqual({ added: 1, known: 1, unrecognised: ['https://example.com/x'], repeated: 0 });
    expect((await pageOf(db, 'wiki:it:Roma'))?.visitCount).toBe(1);
    const added = await pageOf(db, 'wiki:it:Entropia');
    expect(added?.visitCount).toBe(1);
    const visits = await read(db, ['visits'], (tx) => tx.objectStore('visits').getAll());
    expect(visits.find((visit) => visit.page === 'wiki:it:Entropia')).toMatchObject({ time: T0 + DAY, source: 'manual' });
  });

  it('brings back a page the owner removed, with the new visit only', async () => {
    const db = await fresh();
    await recordVisits(db, [{ url: 'https://it.wikipedia.org/wiki/Roma', time: T0, how: 'link', source: 'live' }]);
    await removePages(db, ['wiki:it:Roma'], T0 + 1000);
    expect((await addList(db, 'it.wikipedia.org/wiki/Roma', T0 + DAY)).added).toBe(1);
    expect(await pageOf(db, 'wiki:it:Roma')).toMatchObject({ visitCount: 1, firstVisit: T0 + DAY });
  });
});

describe('removePages and undoRemovals', () => {
  const ROMA = { url: 'https://it.wikipedia.org/wiki/Roma', time: T0, how: 'link', source: 'history' } as const;
  const ENTROPIA = { url: 'https://it.wikipedia.org/wiki/Entropia', time: T0 + 5000, how: 'link', source: 'history' } as const;

  it('remove pages and their visits, and Undo puts every one back as it was', async () => {
    const db = await fresh();
    await recordVisits(db, [ROMA, ENTROPIA, { ...ROMA, time: T0 + DAY }]);
    const before = await read(db, ['pages', 'visits'], (tx) => Promise.all([tx.objectStore('pages').getAll(), tx.objectStore('visits').count()]));
    const removals = await removePages(db, ['wiki:it:Roma', 'wiki:it:Entropia', 'wiki:it:Nessuna'], T0 + 2 * DAY);
    expect(removals.map((removal) => removal.page.key)).toEqual(['wiki:it:Roma', 'wiki:it:Entropia']);
    expect(await read(db, ['pages', 'visits'], (tx) => Promise.all([tx.objectStore('pages').count(), tx.objectStore('visits').count()]))).toEqual([0, 0]);
    await undoRemovals(db, removals);
    const after = await read(db, ['pages', 'visits', 'removed'], (tx) =>
      Promise.all([tx.objectStore('pages').getAll(), tx.objectStore('visits').count(), tx.objectStore('removed').count()]),
    );
    expect([after[0], after[1]]).toEqual(before);
    expect(after[2]).toBe(0);
  });

  it('keep a removed page out of a history import of the visits it had', async () => {
    const db = await fresh();
    await recordVisits(db, [ROMA, ENTROPIA]);
    await removePages(db, ['wiki:it:Roma'], T0 + DAY);
    const counts = await recordVisits(db, [ROMA, { ...ROMA, time: T0 + DAY / 2 }, ENTROPIA]);
    expect(counts).toEqual({ added: 0, known: 1, skipped: 2, invalid: 0 });
    expect(await pageOf(db, 'wiki:it:Roma')).toBeUndefined();
  });
});

describe('the archive reads of the Library', () => {
  it('find the pages with a visit in a period through the index on time', async () => {
    const db = await fresh();
    await recordVisits(db, [
      { url: 'https://it.wikipedia.org/wiki/Roma', time: T0, how: 'link', source: 'live' },
      { url: 'https://it.wikipedia.org/wiki/Roma', time: T0 + 3 * DAY, how: 'link', source: 'live' },
      { url: 'https://it.wikipedia.org/wiki/Entropia', time: T0 + DAY, how: 'link', source: 'live' },
    ]);
    expect([...(await pagesVisitedIn(db, { from: T0 + DAY, to: T0 + 2 * DAY }))]).toEqual(['wiki:it:Entropia']);
    expect([...(await pagesVisitedIn(db, { from: T0 + 2 * DAY, to: Infinity }))]).toEqual(['wiki:it:Roma']);
    expect((await pagesVisitedIn(db, { from: -Infinity, to: T0 + 1 })).size).toBe(1);
  });

  it('read the topics of the last graph built only from a record of this version', async () => {
    const db = await fresh();
    expect((await loadGraphTopics(db)).size).toBe(0);
    const pageTopics = new Map<string, TopicChoice>([['wiki:it:Roma', { topic: 'places', reason: 'neighbours' }]]);
    await write(db, ['derived'], (tx) => tx.objectStore('derived').put({ name: CACHE_NAME, value: { format: CACHE_FORMAT, clustering: { pageTopics } } }));
    expect(await loadGraphTopics(db)).toEqual(pageTopics);
    await write(db, ['derived'], (tx) => tx.objectStore('derived').put({ name: CACHE_NAME, value: { format: CACHE_FORMAT - 1, clustering: { pageTopics } } }));
    expect((await loadGraphTopics(db)).size).toBe(0);
  });
});
