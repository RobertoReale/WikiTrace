// What a subject's panel shows and keeps (PLAN.md task 5.2), without a page: its connections
// turned to its side, grouped by type and sorted by weight (src/ui/graph/connections.ts); its
// pages, visits and the owner's topic read from the archive and written back on every page
// (src/ui/graph/subject.ts); and pins kept in `meta` (src/ui/graph/pins.ts).

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { reasonText } from '../../src/core/reasons';
import type { Override, Page, Visit } from '../../src/core/types';
import { openArchive, read, write, type ArchiveDb } from '../../src/db/index';
import type { GraphEdge } from '../../src/graph/build';
import { exploreHash, subjectOfHash } from '../../src/ui/graph/address';
import { groupConnections } from '../../src/ui/graph/connections';
import { loadPins, parsePins, PINS_META, savePin } from '../../src/ui/graph/pins';
import { loadSubject, setSubjectTopic } from '../../src/ui/graph/subject';

const TITLES: Record<string, string> = { Q1: 'Entropia', Q2: 'Calore', Q3: 'Termodinamica', 'ilpost:a': 'Il caldo', 'ilpost:b': 'Il freddo' };
const titleOf = (id: string): string => TITLES[id] ?? id;

describe('groupConnections', () => {
  const edges: GraphEdge[] = [
    { type: 'link', source: 'Q1', target: 'Q2', weight: 0.4, reason: { both: false } },
    { type: 'link', source: 'Q1', target: 'Q3', weight: 0.9, reason: { both: true } },
    { type: 'trail', source: 'Q2', target: 'Q1', weight: 2, reason: { times: 3, inferred: 0 } },
    { type: 'trail', source: 'Q1', target: 'Q3', weight: 0.5, reason: { times: 0, inferred: 1 } },
    { type: 'shared', source: 'Q1', target: 'ilpost:b', weight: 0.7, reason: { tags: ['caldo'] } },
    { type: 'about', source: 'ilpost:a', target: 'Q1', weight: 1.1, reason: { qid: 'Q1', articles: 1 } },
    // Not Q1's.
    { type: 'link', source: 'Q2', target: 'Q3', weight: 5, reason: { both: false } },
  ];

  it('turns each edge to the subject\'s side, groups them in the order of the types and puts the heaviest first', () => {
    const groups = groupConnections('Q1', edges, titleOf);
    expect(groups.map((group) => group.type)).toEqual(['trail', 'link', 'about', 'shared']);
    expect(groups.map((group) => group.connections.map((c) => [c.other, reasonText(c.reason), c.inferred]))).toEqual([
      [
        ['Q2', 'You opened it from Calore 3 times', false],
        ['Q3', 'You probably opened Termodinamica from it once', true],
      ],
      [
        ['Q3', 'Termodinamica and it link to each other', false],
        ['Q2', 'It links to Calore', false],
      ],
      [['ilpost:a', 'Il caldo is tagged with it', false]],
      [['ilpost:b', 'Shares the tag caldo with Il freddo', false]],
    ]);
  });

  it('leaves out the types the subject has no edge of', () => {
    expect(groupConnections('ilpost:a', edges, titleOf)).toEqual([
      { type: 'about', connections: [{ other: 'Q1', weight: 1.1, reason: ['Tagged ', { name: 'Entropia' }], inferred: false }] },
    ]);
    expect(groupConnections('nobody', edges, titleOf)).toEqual([]);
  });
});

let counter = 0;
const opened: ArchiveDb[] = [];

afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

async function freshDb(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `graph-panel-${String(++counter)}` });
  opened.push(db);
  return db;
}

function page(key: string, title: string, url: string, extra: Partial<Page> = {}): Page {
  return { key, site: key.startsWith('treccani:') ? 'treccani' : 'wikipedia', kind: 'article', url, title, firstVisit: 0, lastVisit: 0, visitCount: 0, ...extra };
}

describe('the subject in the archive', () => {
  async function stored(): Promise<ArchiveDb> {
    const db = await freshDb();
    const pages = [
      page('wiki:it:Entropia', 'Entropia', 'https://it.wikipedia.org/wiki/Entropia', { lang: 'it', visitCount: 2 }),
      page('wiki:en:Entropy', 'Entropy', 'https://en.wikipedia.org/wiki/Entropy', { lang: 'en', visitCount: 1, v1Visits: 4 }),
      page('treccani:entropia', 'entropia', 'javascript:alert(1)', { visitCount: 0 }),
    ];
    const visits: Visit[] = [
      { page: 'wiki:it:Entropia', time: 1000, how: 'typed', source: 'live' },
      { page: 'wiki:it:Entropia', time: 3000, how: 'typed', source: 'live' },
      { page: 'wiki:en:Entropy', time: 2000, how: 'typed', source: 'live' },
      { page: 'wiki:it:Altro', time: 2500, how: 'typed', source: 'live' },
    ];
    await write(db, ['pages', 'visits', 'facts', 'overrides'], async (tx) => {
      await Promise.all([
        ...pages.map((record) => tx.objectStore('pages').put(record)),
        ...visits.map((record) => tx.objectStore('visits').put(record)),
        tx.objectStore('facts').put({ key: 'treccani:entropia', title: 'ENTROPIA', rawTopics: {}, categories: [], tags: [], concepts: [], linkHashes: new Float64Array(), titleHashes: new Float64Array(), status: 'done', fetchedAt: 0, version: 1 }),
        tx.objectStore('overrides').put({ key: 'wiki:en:Entropy', category: 'fisica' }),
      ]);
    });
    return db;
  }
  const keys = ['wiki:it:Entropia', 'wiki:en:Entropy', 'treccani:entropia'];

  it('lists its pages with their titles and openable addresses, its visits newest first and the undated ones', async () => {
    const db = await stored();
    const subject = await loadSubject(db, keys);
    expect(subject.pages.map((p) => [p.key, p.title, p.url, p.visits])).toEqual([
      ['wiki:it:Entropia', 'Entropia', 'https://it.wikipedia.org/wiki/Entropia', 2],
      ['wiki:en:Entropy', 'Entropy', 'https://en.wikipedia.org/wiki/Entropy', 4],
      // The site's own title; an address that is not http(s) is not offered.
      ['treccani:entropia', 'ENTROPIA', undefined, 0],
    ]);
    expect(subject.visits).toEqual([3000, 2000, 1000]);
    expect(subject.undated).toBe(3);
    expect(subject.override).toBeUndefined();
  });

  it('writes the owner\'s topic on every page of the subject, keeps what else an override holds, and takes it away again', async () => {
    const db = await stored();
    await setSubjectTopic(db, keys, 'history', 1000);
    const overrides = (): Promise<Override[]> => read(db, ['overrides'], (tx) => tx.objectStore('overrides').getAll());
    expect(await overrides()).toEqual([
      { key: 'treccani:entropia', topic: 'history', at: 1000 },
      { key: 'wiki:en:Entropy', category: 'fisica', topic: 'history', at: 1000 },
      { key: 'wiki:it:Entropia', topic: 'history', at: 1000 },
    ]);
    expect((await loadSubject(db, keys)).override).toBe('history');
    expect((await loadSubject(db, keys.slice(0, 1))).override).toBe('history');

    await setSubjectTopic(db, keys.slice(1), 'science', 2000);
    expect((await loadSubject(db, keys)).override).toBe('mixed');

    // Taken away, each record keeps when, so that merging an older backup does not bring the topic back.
    await setSubjectTopic(db, keys, undefined, 3000);
    expect(await overrides()).toEqual([
      { key: 'treccani:entropia', at: 3000 },
      { key: 'wiki:en:Entropy', category: 'fisica', at: 3000 },
      { key: 'wiki:it:Entropia', at: 3000 },
    ]);
    expect((await loadSubject(db, keys)).override).toBeUndefined();
  });
});

describe('the chosen subject in the address', () => {
  it('reads and writes it in Explore\'s query, whatever characters its id holds', () => {
    expect(exploreHash({ filters: {} })).toBe('#/explore');
    expect(exploreHash({ subject: 'Q11', filters: {} })).toBe('#/explore?subject=Q11');
    const key = 'ilpost:2026/03/01/caffè, & tè?';
    expect(subjectOfHash(exploreHash({ subject: key, filters: {} }))).toBe(key);
    expect(subjectOfHash('#/explore?subject=Q11')).toBe('Q11');
    expect(subjectOfHash('#/explore')).toBeUndefined();
    expect(subjectOfHash('#/explore?subject=')).toBeUndefined();
    expect(subjectOfHash('#/library?subject=Q11')).toBeUndefined();
  });
});

describe('pins', () => {
  it('keeps each pin until it is taken away, beside the other pins', async () => {
    const db = await freshDb();
    expect(await loadPins(db)).toEqual(new Map());
    await savePin(db, 'Q1', { x: 1.5, y: -2 });
    await savePin(db, 'wiki:it:Roma', { x: 0, y: 3 });
    expect(await loadPins(db)).toEqual(new Map([['Q1', { x: 1.5, y: -2 }], ['wiki:it:Roma', { x: 0, y: 3 }]]));
    expect(await savePin(db, 'Q1', undefined)).toEqual(new Map([['wiki:it:Roma', { x: 0, y: 3 }]]));
    const record = await read(db, ['meta'], (tx) => tx.objectStore('meta').get(PINS_META));
    expect(record?.value).toEqual({ 'wiki:it:Roma': [0, 3] });
  });

  it('reads a damaged record as the pins it still holds', () => {
    expect(parsePins(null)).toEqual(new Map());
    expect(parsePins([1, 2])).toEqual(new Map());
    expect(parsePins({ a: [1, 2], b: [1], c: ['1', 2], d: [Infinity, 0], e: 'x' })).toEqual(new Map([['a', { x: 1, y: 2 }]]));
  });
});
