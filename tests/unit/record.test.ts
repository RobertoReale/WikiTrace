// The one way in on IndexedDB (src/db/record.ts, on fake-indexeddb): recording, removing with
// Undo, merging a redirect into its target, and the properties of PLAN.md invariant 1 over
// random batches from a seeded generator: the same batch twice changes nothing, and any split or
// order of batches gives the same archive.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import type { Page, Visit } from '../../src/core/types';
import { openArchive, read, STORE_NAMES, write, type ArchiveDb } from '../../src/db/index';
import { mergePages, recordVisits, removePage, undoRemove, type VisitInput } from '../../src/db/record';
import { Random } from '../fixtures/archive';

let counter = 0;
const open: ArchiveDb[] = [];

async function fresh(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `record-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

/** Every record of the archive, visits without their ids (which depend on the order of writes). */
async function dump(db: ArchiveDb) {
  return read(db, STORE_NAMES, async (tx) => {
    const [pages, visits, aliases, removed, overrides, reading] = await Promise.all([
      tx.objectStore('pages').getAll(),
      tx.objectStore('visits').index('page-time').getAll(),
      tx.objectStore('aliases').getAll(),
      tx.objectStore('removed').getAll(),
      tx.objectStore('overrides').getAll(),
      tx.objectStore('reading').getAll(),
    ]);
    for (const visit of visits) delete visit.id;
    return { pages, visits, aliases, removed, overrides, reading };
  });
}

const T0 = Date.UTC(2026, 5, 1, 10, 0, 0);
const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';

function visit(url: string, time: number, extra: Partial<VisitInput> = {}): VisitInput {
  return { url, time: T0 + time, how: 'link', source: 'history', ...extra };
}

describe('recordVisits', () => {
  it('writes the pages and visits of a batch and says what it did', async () => {
    const db = await fresh();
    const counts = await recordVisits(db, [
      visit(ENTROPIA, 0, { title: 'Entropia' }),
      visit(ENTROPIA, 400, { source: 'live', fromUrl: CALORE }),
      visit(CALORE, -60_000),
      visit('https://example.com/', 0),
    ]);
    expect(counts).toEqual({ added: 2, known: 1, skipped: 0, invalid: 1 });
    const { pages, visits } = await dump(db);
    expect(pages.map((p) => [p.key, p.visitCount, p.firstVisit])).toEqual([
      ['wiki:it:Calore', 1, T0 - 60_000],
      ['wiki:it:Entropia', 1, T0],
    ]);
    expect(visits).toEqual([
      { page: 'wiki:it:Calore', time: T0 - 60_000, how: 'link', source: 'history' },
      { page: 'wiki:it:Entropia', time: T0, until: T0 + 400, from: 'wiki:it:Calore', how: 'link', source: 'live' },
    ]);
  });

  it('changes nothing when the same batch comes again, and counts it as known', async () => {
    const db = await fresh();
    const batch = [visit(ENTROPIA, 0), visit(ENTROPIA, 30_000, { title: 'Entropia (fisica)' }), visit(CALORE, 5)];
    await recordVisits(db, batch);
    const before = await dump(db);
    expect(await recordVisits(db, batch)).toEqual({ added: 0, known: 3, skipped: 0, invalid: 0 });
    expect(await dump(db)).toEqual(before);
  });

  it('loses no visit when two batches for the same page run at once', async () => {
    const db = await fresh();
    await Promise.all([
      recordVisits(db, [visit(ENTROPIA, 0)]),
      recordVisits(db, [visit(ENTROPIA, 60_000)]),
      recordVisits(db, [visit(ENTROPIA, 120_000)]),
    ]);
    const { pages, visits } = await dump(db);
    expect(visits).toHaveLength(3);
    expect(pages[0]?.visitCount).toBe(3);
  });

  it('gives a batch of many pages, which reads aliases and removals whole, the same archive as one visit at a time', async () => {
    const many = Array.from({ length: 150 }, (_, i) => visit(`https://it.wikipedia.org/wiki/Pagina_${String(i)}`, i * 10_000));
    const batch = [...many, visit('https://it.wikipedia.org/wiki/Battiato', 5), visit(ENTROPIA, 7), visit(ENTROPIA, 900_000)];
    const prepare = async () => {
      const db = await fresh();
      await mergePages(db, 'wiki:it:Battiato', 'wiki:it:Franco Battiato');
      await recordVisits(db, [visit(ENTROPIA, 0)]);
      await removePage(db, 'wiki:it:Entropia', T0 + 600_000);
      return db;
    };
    const whole = await prepare();
    expect(await recordVisits(whole, batch)).toEqual({ added: 152, known: 0, skipped: 1, invalid: 0 });
    const single = await prepare();
    for (const input of batch) await recordVisits(single, [input]);
    const expected = await dump(single);
    expect(await dump(whole)).toEqual(expected);
    expect(expected.pages.map((p) => p.key)).toContain('wiki:it:Franco Battiato');
    expect(expected.visits.filter((v) => v.page === 'wiki:it:Entropia')).toHaveLength(1);
  });

  it('records the owner custom sites only when given them', async () => {
    const db = await fresh();
    const url = 'https://www.example.org/notes?id=4&utm_source=feed';
    expect(await recordVisits(db, [visit(url, 0)])).toMatchObject({ added: 0, invalid: 1 });
    expect(await recordVisits(db, [visit(url, 0)], { custom: [{ host: 'example.org' }] })).toMatchObject({ added: 1 });
    expect((await dump(db)).pages.map((p) => [p.key, p.url])).toEqual([['web:example.org/notes?id=4', 'https://www.example.org/notes?id=4']]);
  });
});

describe('removePage and undoRemove', () => {
  async function withHistory() {
    const db = await fresh();
    await recordVisits(db, [visit(ENTROPIA, 0, { title: 'Entropia (fisica)' }), visit(ENTROPIA, 60_000), visit(CALORE, 1000, { fromUrl: ENTROPIA })]);
    return db;
  }

  it('removes the page and its visits, keeps visits that came from it, and remembers when', async () => {
    const db = await withHistory();
    const removal = await removePage(db, 'wiki:it:Entropia', T0 + 120_000);
    expect(removal?.visits).toHaveLength(2);
    const { pages, visits, removed } = await dump(db);
    expect(pages.map((p) => p.key)).toEqual(['wiki:it:Calore']);
    expect(visits.map((v) => [v.page, v.from])).toEqual([['wiki:it:Calore', 'wiki:it:Entropia']]);
    expect(removed).toEqual([{ key: 'wiki:it:Entropia', at: T0 + 120_000 }]);
    expect(await removePage(db, 'wiki:it:Nessuna', T0)).toBeNull();
  });

  it('dates the removal after every visit it removed, even one dated later than the clock', async () => {
    const db = await withHistory();
    const removal = await removePage(db, 'wiki:it:Entropia', T0 + 30_000);
    expect(removal?.removed.at).toBe(T0 + 60_000);
  });

  it('keeps the page removed through an import of the same visits, and brings it back with a newer visit only', async () => {
    const db = await withHistory();
    await removePage(db, 'wiki:it:Entropia', T0 + 120_000);
    const counts = await recordVisits(db, [visit(ENTROPIA, 0), visit(ENTROPIA, 60_000), visit(CALORE, 1000)]);
    expect(counts).toEqual({ added: 0, known: 1, skipped: 2, invalid: 0 });
    expect((await dump(db)).pages.map((p) => p.key)).toEqual(['wiki:it:Calore']);

    await recordVisits(db, [visit(ENTROPIA, 200_000, { source: 'live' }), visit(ENTROPIA, 0)]);
    const { pages, visits, removed } = await dump(db);
    expect(pages.find((p) => p.key === 'wiki:it:Entropia')).toMatchObject({ visitCount: 1, firstVisit: T0 + 200_000, title: 'Entropia' });
    expect(visits.filter((v) => v.page === 'wiki:it:Entropia')).toHaveLength(1);
    expect(removed).toHaveLength(1);
  });

  it('undoes a removal exactly', async () => {
    const db = await withHistory();
    const before = await dump(db);
    const removal = await removePage(db, 'wiki:it:Entropia', T0 + 120_000);
    if (!removal) throw new Error('nothing removed');
    await undoRemove(db, removal);
    expect(await dump(db)).toEqual(before);
    const ids = await read(db, ['visits'], (tx) => tx.objectStore('visits').getAllKeys());
    expect(ids.sort()).toEqual(removal.visits.map((v) => v.id).concat([3]).sort());
  });

  it('undoes a removal after the page came back, keeping the visit that brought it back', async () => {
    const db = await withHistory();
    const removal = await removePage(db, 'wiki:it:Entropia', T0 + 120_000);
    if (!removal) throw new Error('nothing removed');
    await recordVisits(db, [visit(ENTROPIA, 200_000, { source: 'live' })]);
    await undoRemove(db, removal);
    const { pages, removed } = await dump(db);
    expect(pages.find((p) => p.key === 'wiki:it:Entropia')).toMatchObject({ visitCount: 3, title: 'Entropia (fisica)', firstVisit: T0 });
    expect(removed).toEqual([]);
  });

  it('restores the earlier removal when undoing a second one', async () => {
    const db = await withHistory();
    await removePage(db, 'wiki:it:Entropia', T0 + 120_000);
    await recordVisits(db, [visit(ENTROPIA, 200_000, { source: 'live' })]);
    const second = await removePage(db, 'wiki:it:Entropia', T0 + 300_000);
    if (!second) throw new Error('nothing removed');
    expect(second.previous).toEqual({ key: 'wiki:it:Entropia', at: T0 + 120_000 });
    await undoRemove(db, second);
    expect((await dump(db)).removed).toEqual([{ key: 'wiki:it:Entropia', at: T0 + 120_000 }]);
  });
});

describe('mergePages', () => {
  const BATTIATO = 'https://it.wikipedia.org/wiki/Battiato';
  const FRANCO = 'https://it.wikipedia.org/wiki/Franco_Battiato';

  it('moves the visits, override and reading-list entry of a redirect to its target', async () => {
    const db = await fresh();
    await recordVisits(db, [
      visit(BATTIATO, 0, { title: 'Franco Battiato - Wikipedia' }),
      visit(FRANCO, 300, { fromUrl: BATTIATO }),
      visit(BATTIATO, 90_000),
      visit(CALORE, 100_000, { fromUrl: BATTIATO }),
    ]);
    await write(db, ['overrides', 'reading'], async (tx) => {
      await tx.objectStore('overrides').put({ key: 'wiki:it:Battiato', topic: 'arts' });
      await tx.objectStore('reading').put({ key: 'wiki:it:Battiato', title: 'Battiato', url: BATTIATO, category: 'musica', savedAt: T0 });
    });

    await mergePages(db, 'wiki:it:Battiato', 'wiki:it:Franco Battiato');

    const { pages, visits, aliases, overrides, reading } = await dump(db);
    expect(pages.map((p) => [p.key, p.visitCount, p.title])).toEqual([
      ['wiki:it:Calore', 1, 'Calore'],
      ['wiki:it:Franco Battiato', 2, 'Franco Battiato - Wikipedia'],
    ]);
    // The redirect visit and the target's own, 300 ms apart, are one visit; its from was the redirect.
    expect(visits.filter((v) => v.page === 'wiki:it:Franco Battiato')).toEqual([
      { page: 'wiki:it:Franco Battiato', time: T0, until: T0 + 300, how: 'link', source: 'history' },
      { page: 'wiki:it:Franco Battiato', time: T0 + 90_000, how: 'link', source: 'history' },
    ]);
    expect(visits.find((v) => v.page === 'wiki:it:Calore')?.from).toBe('wiki:it:Battiato');
    expect(aliases).toEqual([{ alias: 'wiki:it:Battiato', key: 'wiki:it:Franco Battiato' }]);
    expect(overrides).toEqual([{ key: 'wiki:it:Franco Battiato', topic: 'arts' }]);
    expect(reading).toMatchObject([{ key: 'wiki:it:Franco Battiato', category: 'musica' }]);

    // Later visits of the redirect land on the target.
    await recordVisits(db, [visit(BATTIATO, 500_000)]);
    expect((await dump(db)).pages.find((p) => p.key === 'wiki:it:Franco Battiato')?.visitCount).toBe(3);
  });

  it('creates the target page from its key when only the redirect was visited', async () => {
    const db = await fresh();
    await recordVisits(db, [visit(BATTIATO, 0)]);
    await mergePages(db, 'wiki:it:Battiato', 'wiki:it:Franco Battiato');
    expect((await dump(db)).pages).toEqual<Page[]>([
      {
        key: 'wiki:it:Franco Battiato',
        site: 'wikipedia',
        kind: 'article',
        lang: 'it',
        url: FRANCO,
        title: 'Franco Battiato',
        firstVisit: T0,
        lastVisit: T0,
        visitCount: 1,
      },
    ]);
  });

  it("keeps the target's own override and reading-list entry", async () => {
    const db = await fresh();
    await write(db, ['overrides', 'reading'], async (tx) => {
      await tx.objectStore('overrides').put({ key: 'wiki:it:Battiato', topic: 'arts', name: 'Musica' });
      await tx.objectStore('overrides').put({ key: 'wiki:it:Franco Battiato', topic: 'media' });
      await tx.objectStore('reading').put({ key: 'wiki:it:Battiato', title: 'B', url: BATTIATO, category: 'a', savedAt: T0 });
      await tx.objectStore('reading').put({ key: 'wiki:it:Franco Battiato', title: 'F', url: FRANCO, category: 'b', savedAt: T0 });
    });
    await mergePages(db, 'wiki:it:Battiato', 'wiki:it:Franco Battiato');
    const { overrides, reading } = await dump(db);
    expect(overrides).toEqual([{ key: 'wiki:it:Franco Battiato', topic: 'media', name: 'Musica' }]);
    expect(reading).toMatchObject([{ key: 'wiki:it:Franco Battiato', title: 'F' }]);
  });

  it('follows the target when it is itself an alias, and turns a redirect round when a page is moved back', async () => {
    const db = await fresh();
    await mergePages(db, 'wiki:it:B', 'wiki:it:C');
    await mergePages(db, 'wiki:it:A', 'wiki:it:B');
    expect((await dump(db)).aliases).toEqual([
      { alias: 'wiki:it:A', key: 'wiki:it:C' },
      { alias: 'wiki:it:B', key: 'wiki:it:C' },
    ]);
    await recordVisits(db, [visit('https://it.wikipedia.org/wiki/C', 0)]);
    await mergePages(db, 'wiki:it:C', 'wiki:it:B');
    const { aliases, pages } = await dump(db);
    expect(aliases).toEqual([
      { alias: 'wiki:it:A', key: 'wiki:it:C' },
      { alias: 'wiki:it:C', key: 'wiki:it:B' },
    ]);
    expect(pages.map((p) => [p.key, p.visitCount])).toEqual([['wiki:it:B', 1]]);
    await recordVisits(db, [visit('https://it.wikipedia.org/wiki/A', 60_000)]);
    expect((await dump(db)).pages.map((p) => [p.key, p.visitCount])).toEqual([['wiki:it:B', 2]]);
  });

  it('does not move redirect visits older than the removal of the target', async () => {
    const db = await fresh();
    await recordVisits(db, [visit(FRANCO, 0), visit(BATTIATO, 60_000), visit(BATTIATO, 600_000)]);
    await removePage(db, 'wiki:it:Franco Battiato', T0 + 120_000);
    await mergePages(db, 'wiki:it:Battiato', 'wiki:it:Franco Battiato');
    const { visits } = await dump(db);
    expect(visits).toEqual([{ page: 'wiki:it:Franco Battiato', time: T0 + 600_000, how: 'link', source: 'history' }]);
  });
});

// ---------------------------------------------------------------------------------------------
// Properties over random batches

const CUSTOM = [{ host: 'example.org' }];

interface PoolPage {
  forms: string[];
  titles: string[];
}

/** Pages in every form an address can take, with the titles sources give them. */
const POOL: PoolPage[] = [
  {
    forms: [ENTROPIA, 'https://it.m.wikipedia.org/wiki/Entropia', 'https://it.wikipedia.org/w/index.php?title=Entropia', `${ENTROPIA}#Storia`],
    titles: ['Entropia', 'Entropia - Wikipedia', 'Entropia (fisica)'],
  },
  { forms: ['https://en.wikipedia.org/wiki/Entropia', 'https://en.m.wikipedia.org/wiki/Entropia'], titles: ['Entropia - Wikipedia', 'Entropia'] },
  { forms: [CALORE, 'https://it.wikipedia.org/wiki/calore'], titles: ['Calore', 'Calore - Wikipedia'] },
  // A redirect, made an alias of Franco Battiato before the batches, and its target.
  { forms: ['https://it.wikipedia.org/wiki/Battiato', 'https://it.m.wikipedia.org/wiki/Battiato'], titles: ['Battiato', 'Franco Battiato - Wikipedia'] },
  { forms: ['https://it.wikipedia.org/wiki/Franco_Battiato'], titles: ['Franco Battiato', 'Franco Battiato - Wikipedia', 'Battiato'] },
  // Removed before the batches: only its later visits come back.
  { forms: ['https://it.wikipedia.org/wiki/Roma', 'https://it.m.wikipedia.org/wiki/Roma'], titles: ['Roma', 'Roma - Wikipedia'] },
  {
    forms: ['https://www.treccani.it/enciclopedia/entropia/', 'https://www.treccani.it/enciclopedia/Entropia', 'https://treccani.it/enciclopedia/entropia'],
    titles: ['Entropia - Enciclopedia - Treccani', 'Entropia', 'entropia'],
  },
  {
    forms: ['https://www.ilpost.it/2026/05/30/una-storia/', 'https://ilpost.it/2026/05/30/una-storia'],
    titles: ['Una storia', 'Una storia - Il Post', 'Una storia, aggiornata'],
  },
  {
    forms: ['https://www.example.org/notes?b=2&a=1', 'https://example.org/notes?a=1&b=2&utm_source=feed', 'http://example.org/notes?a=1&b=2#top'],
    titles: ['Notes', 'Notes | Example'],
  },
];
const UNTRACKED = ['https://example.com/', 'https://it.wikiquote.org/wiki/Entropia', 'not an address'];
const REMOVED_AT = T0 + 300_000;
const HOWS = ['link', 'newtab', 'typed', 'other'] as const;
const SOURCES = ['live', 'history', 'takeout', 'v1', 'manual'] as const;

/** The archive every run starts from: an alias, and a removed page. */
async function base(): Promise<ArchiveDb> {
  const db = await fresh();
  await mergePages(db, 'wiki:it:Battiato', 'wiki:it:Franco Battiato');
  await recordVisits(db, [visit('https://it.wikipedia.org/wiki/Roma', 100_000)]);
  await removePage(db, 'wiki:it:Roma', REMOVED_AT);
  return db;
}

/**
 * A batch of reports: visits at random times over ten minutes, so that some fall within 2 s of
 * another visit of their page and chain; each reported again by other sources with up to 2 s of
 * difference, in other forms, with and without its from and title; and invalid inputs.
 */
function randomBatch(rng: Random): VisitInput[] {
  const inputs: VisitInput[] = [];
  const visits = rng.int(10, 80);
  for (let i = 0; i < visits; i++) {
    const page = rng.pick(POOL);
    const time = T0 + rng.int(0, 600) * 1000 + rng.int(0, 999);
    const reports = rng.int(1, 4);
    for (let r = 0; r < reports; r++) {
      const report: VisitInput = {
        url: rng.pick(page.forms),
        time: r === 0 ? time : time + rng.int(-1999, 1999),
        how: rng.pick(HOWS),
        source: rng.pick(SOURCES),
      };
      if (rng.chance(0.5)) report.title = rng.chance(0.1) ? '   ' : rng.pick(page.titles);
      if (rng.chance(0.5)) report.fromUrl = rng.chance(0.15) ? rng.pick([...UNTRACKED, ...page.forms]) : rng.pick(rng.pick(POOL).forms);
      inputs.push(report);
    }
  }
  for (let i = rng.int(0, 3); i > 0; i--) {
    inputs.push({ url: rng.pick(UNTRACKED), time: T0, how: 'link', source: 'live' });
    inputs.push({ url: ENTROPIA, time: rng.pick([Number.NaN, -1, Infinity]), how: 'link', source: 'live' });
  }
  return rng.shuffle(inputs);
}

/** `inputs` shuffled and cut into one to six batches. */
function randomSplit(rng: Random, inputs: readonly VisitInput[]): VisitInput[][] {
  const shuffled = rng.shuffle([...inputs]);
  const cuts = rng
    .sample(
      Array.from({ length: shuffled.length - 1 }, (_, i) => i + 1),
      rng.int(0, 5),
    )
    .sort((a, b) => a - b);
  return [0, ...cuts].map((start, i) => shuffled.slice(start, cuts[i] ?? shuffled.length));
}

describe('properties of recordVisits over random batches', () => {
  const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);

  it.each(SEEDS)('seed %i: the same batch twice changes nothing', async (seed) => {
    const rng = new Random(`record-twice:${String(seed)}`);
    const batch = randomBatch(rng);
    const db = await base();
    const first = await recordVisits(db, batch, { custom: CUSTOM });
    expect(first.added + first.known + first.skipped + first.invalid).toBe(batch.length);
    const once = await dump(db);
    expect(once.visits.length).toBeGreaterThan(0);

    const second = await recordVisits(db, batch, { custom: CUSTOM });
    expect(await dump(db)).toEqual(once);
    expect(second).toEqual({ added: 0, known: first.added + first.known, skipped: first.skipped, invalid: first.invalid });
  });

  it.each(SEEDS)('seed %i: any split or order of batches gives the same archive', async (seed) => {
    const rng = new Random(`record-split:${String(seed)}`);
    const batch = randomBatch(rng);
    const whole = await base();
    await recordVisits(whole, batch, { custom: CUSTOM });
    const expected = await dump(whole);

    for (let round = 0; round < 3; round++) {
      const db = await base();
      const parts = randomSplit(rng, batch);
      for (const part of parts) await recordVisits(db, part, { custom: CUSTOM });
      expect(await dump(db)).toEqual(expected);
    }
  });

  it('meets, over the seeds, every case the rules are for', async () => {
    // Without these the properties above could pass on batches too easy to tell anything.
    const seen = { chained: 0, untilKept: 0, alias: 0, skipped: 0, ownTitle: 0, fromWon: 0 };
    for (const seed of SEEDS) {
      const batch = randomBatch(new Random(`record-twice:${String(seed)}`));
      const db = await base();
      const counts = await recordVisits(db, batch, { custom: CUSTOM });
      const { pages, visits } = await dump(db);
      seen.skipped += counts.skipped;
      seen.untilKept += visits.filter((v) => v.until !== undefined).length;
      seen.chained += visits.filter((v: Visit) => (v.until ?? v.time) - v.time > 2000).length;
      seen.alias += pages.filter((p) => p.key === 'wiki:it:Franco Battiato').length;
      seen.ownTitle += pages.filter((p) => p.title.includes(' - ')).length;
      seen.fromWon += visits.filter((v) => v.from !== undefined && v.until !== undefined).length;
    }
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(5);
  });
});
