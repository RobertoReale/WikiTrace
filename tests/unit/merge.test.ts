// The merge of two copies of the owner's records (src/core/merge.ts, BRIEF.md section 13), which
// importing a backup uses and sync will: the rules one by one, then the properties of PLAN.md task
// 6.5 over random copies from a seeded generator, removals, overrides, aliases and the reading
// list included: merging twice changes nothing, and the order of the copies does not matter.

import { describe, expect, it } from 'vitest';
import { identifyPage } from '../../src/core/keys';
import { mergeRecords, noRecords, type Records } from '../../src/core/merge';
import type { CustomSite } from '../../src/core/sites';
import type { Override, Page, ReadingEntry, TopicId, Visit, VisitHow, VisitSource } from '../../src/core/types';
import { Random } from '../fixtures/archive';

const T0 = Date.UTC(2026, 2, 9, 10, 0, 0);
const SECOND = 1000;
const RICETTARIO: CustomSite = { host: 'ricettario.example' };

function keyOf(url: string, custom: readonly CustomSite[] = [RICETTARIO]): string {
  const identity = identifyPage(url, custom);
  if (!identity) throw new Error(`${url} is no tracked page`);
  return identity.key;
}

const ENTROPIA = keyOf('https://it.wikipedia.org/wiki/Entropia');
const CALORE = keyOf('https://it.wikipedia.org/wiki/Calore');
const TEORIA = keyOf('https://it.wikipedia.org/wiki/Teoria_del_calore');

function page(url: string, fields: Partial<Page> = {}): Page {
  const identity = identifyPage(url, [RICETTARIO]);
  if (!identity) throw new Error(`${url} is no tracked page`);
  const record: Page = {
    key: identity.key,
    site: identity.site,
    kind: identity.kind,
    url: identity.url,
    title: identity.title,
    firstVisit: T0,
    lastVisit: T0,
    visitCount: 1,
    ...fields,
  };
  if (identity.lang !== undefined && !('lang' in fields)) record.lang = identity.lang;
  return record;
}

function visit(key: string, time: number, fields: Partial<Visit> = {}): Visit {
  return { page: key, time, how: 'link', source: 'live', ...fields };
}

function records(fields: Partial<Records>): Records {
  return { ...noRecords(), ...fields };
}

describe('mergeRecords, rule by rule', () => {
  it('unites the visits of the two copies under the 2-second rule, and derives the pages from them', () => {
    const a = records({ pages: [page('https://it.wikipedia.org/wiki/Entropia')], visits: [visit(ENTROPIA, T0, { source: 'history', how: 'typed' })] });
    const b = records({
      pages: [page('https://it.wikipedia.org/wiki/Entropia', { lastVisit: T0 + 60 * SECOND, visitCount: 2 })],
      visits: [visit(ENTROPIA, T0 + 1500, { from: CALORE }), visit(ENTROPIA, T0 + 60 * SECOND)],
    });
    const merged = mergeRecords(a, b);
    expect(merged.visits).toEqual([
      { page: ENTROPIA, time: T0, until: T0 + 1500, from: CALORE, how: 'link', source: 'live' },
      { page: ENTROPIA, time: T0 + 60 * SECOND, how: 'link', source: 'live' },
    ]);
    expect(merged.pages).toEqual([page('https://it.wikipedia.org/wiki/Entropia', { firstVisit: T0, lastVisit: T0 + 60 * SECOND, visitCount: 2 })]);
  });

  it('keeps a removal at its latest time, drops the visits it covers, and lets a later visit bring the page back', () => {
    const a = records({
      pages: [page('https://it.wikipedia.org/wiki/Entropia', { lastVisit: T0 + 10 * SECOND, visitCount: 2 }), page('https://it.wikipedia.org/wiki/Calore')],
      visits: [visit(ENTROPIA, T0), visit(ENTROPIA, T0 + 10 * SECOND), visit(CALORE, T0)],
    });
    const b = records({
      pages: [page('https://it.wikipedia.org/wiki/Entropia', { firstVisit: T0 + 90 * SECOND, lastVisit: T0 + 90 * SECOND })],
      visits: [visit(ENTROPIA, T0 + 90 * SECOND)],
      removed: [{ key: ENTROPIA, at: T0 + 30 * SECOND }, { key: CALORE, at: T0 + 5 * SECOND }],
    });
    const merged = mergeRecords(a, records({ ...b, removed: [{ key: ENTROPIA, at: T0 + 20 * SECOND }, ...b.removed] }));
    expect(merged.removed).toEqual([
      { key: CALORE, at: T0 + 5 * SECOND },
      { key: ENTROPIA, at: T0 + 30 * SECOND },
    ]);
    expect(merged.visits).toEqual([visit(ENTROPIA, T0 + 90 * SECOND)]);
    expect(merged.pages.map((p) => [p.key, p.visitCount, p.firstVisit])).toEqual([[ENTROPIA, 1, T0 + 90 * SECOND]]);
  });

  it('settles an override by time: the newest wins, a cleared one included, and one without a time is the oldest', () => {
    const old: Override = { key: ENTROPIA, topic: 'science', at: T0 };
    const cleared: Override = { key: ENTROPIA, at: T0 + SECOND };
    const undated: Override = { key: CALORE, topic: 'history', category: 'Fisica' };
    const dated: Override = { key: CALORE, topic: 'science', at: T0 };
    const merged = mergeRecords(records({ overrides: [old, undated] }), records({ overrides: [cleared, dated] }));
    expect(merged.overrides).toEqual([dated, cleared]);
  });

  it('settles a reading-list entry by the last thing done to it', () => {
    const saved: ReadingEntry = { key: ENTROPIA, title: 'Entropia', url: 'https://it.wikipedia.org/wiki/Entropia', category: '', savedAt: T0 };
    const read: ReadingEntry = { ...saved, category: 'Fisica', readAt: T0 + SECOND };
    const unread: ReadingEntry = { ...saved, unreadAt: T0 + 2 * SECOND };
    expect(mergeRecords(records({ reading: [read] }), records({ reading: [saved] })).reading).toEqual([read]);
    expect(mergeRecords(records({ reading: [read] }), records({ reading: [unread] })).reading).toEqual([unread]);
  });

  it("moves what is filed under an alias to its page, the page's own records first", () => {
    const a = records({
      pages: [page('https://it.wikipedia.org/wiki/Teoria_del_calore', { title: 'Teoria del calore', v1Visits: 2 }), page('https://it.wikipedia.org/wiki/Calore', { v1Visits: 3 })],
      visits: [visit(TEORIA, T0 + 30 * SECOND), visit(CALORE, T0)],
      overrides: [{ key: TEORIA, topic: 'history', category: 'Fisica' }, { key: CALORE, topic: 'science' }],
      reading: [{ key: TEORIA, title: 'Teoria del calore', url: 'https://it.wikipedia.org/wiki/Teoria_del_calore', category: '', savedAt: T0 }],
    });
    const b = records({ aliases: [{ alias: TEORIA, key: CALORE }] });
    const merged = mergeRecords(a, b);
    expect(merged.pages.map((p) => [p.key, p.visitCount, p.v1Visits])).toEqual([[CALORE, 2, 5]]);
    expect(merged.visits.map((v) => v.page)).toEqual([CALORE, CALORE]);
    expect(merged.overrides).toEqual([{ key: CALORE, topic: 'science', category: 'Fisica' }]);
    expect(merged.reading.map((entry) => entry.key)).toEqual([CALORE]);
  });

  it('breaks a chain of aliases that closes on itself, whichever copy has which link', () => {
    const a = records({ aliases: [{ alias: CALORE, key: TEORIA }] });
    const b = records({ aliases: [{ alias: TEORIA, key: CALORE }] });
    const merged = mergeRecords(a, b);
    expect(merged.aliases).toHaveLength(1);
    expect(mergeRecords(b, a).aliases).toEqual(merged.aliases);
  });

  it('unites the custom sites', () => {
    const merged = mergeRecords(records({ sites: [RICETTARIO] }), records({ sites: [{ host: 'altro.example' }, RICETTARIO] }));
    expect(merged.sites).toEqual([{ host: 'altro.example' }, RICETTARIO]);
  });
});

// ---------------------------------------------------------------------------------------------
// Properties

const URLS = [
  'https://it.wikipedia.org/wiki/Entropia',
  'https://it.wikipedia.org/wiki/Calore',
  'https://it.wikipedia.org/wiki/Teoria_del_calore',
  'https://it.wikipedia.org/wiki/Termodinamica',
  'https://en.wikipedia.org/wiki/Entropy',
  'https://it.wikipedia.org/wiki/Discussione:Entropia',
  'https://www.treccani.it/enciclopedia/entropia/',
  'https://www.ilpost.it/2026/03/09/la-manovra/',
  'https://www.ricettario.example/pane/',
  'https://www.altro.example/articoli/uno',
];
const SITES: CustomSite[] = [RICETTARIO, { host: 'altro.example' }];
const POOL = URLS.map((url) => {
  const identity = identifyPage(url, SITES);
  if (!identity) throw new Error(`${url} is no tracked page`);
  return identity;
});
const KEYS = [...POOL.map((identity) => identity.key), 'web:sparito.example/pagina'];
const HOWS: VisitHow[] = ['link', 'newtab', 'typed', 'other'];
const SOURCES: VisitSource[] = ['live', 'history', 'takeout', 'v1', 'manual'];
const TOPICS: TopicId[] = ['science', 'history', 'arts'];
const TITLES = ['Entropia', 'Entropia (fisica)', 'Calore', 'Pane', 'Un titolo'];

/** A time in a short span, so that copies share visits, removals and override times often. */
function someTime(rng: Random): number {
  return T0 + rng.int(0, 90) * SECOND + rng.pick([0, 0, rng.int(0, 999)]);
}

function maybe<T>(rng: Random, p: number, value: () => T): T | undefined {
  return rng.chance(p) ? value() : undefined;
}

/** A random copy: not always consistent (counts, visits of no page), as a damaged backup may not be. */
function randomRecords(rng: Random): Records {
  const copy = noRecords();
  copy.sites = rng.sample(SITES, rng.int(0, 2));
  for (const identity of rng.sample(POOL, rng.int(0, POOL.length))) {
    const record: Page = {
      key: identity.key,
      site: identity.site,
      kind: rng.chance(0.15) ? 'other' : identity.kind,
      url: rng.chance(0.2) ? `${identity.url}?x=${String(rng.int(1, 2))}` : identity.url,
      title: rng.chance(0.5) ? identity.title : rng.pick(TITLES),
      firstVisit: someTime(rng),
      lastVisit: someTime(rng),
      visitCount: rng.int(0, 4),
    };
    if (identity.lang !== undefined) record.lang = identity.lang;
    const v1 = maybe(rng, 0.2, () => rng.int(1, 9));
    if (v1 !== undefined) record.v1Visits = v1;
    copy.pages.push(record);
  }
  for (let i = rng.int(0, 25); i > 0; i--) {
    const time = someTime(rng);
    const record: Visit = { page: rng.pick(KEYS), time, how: rng.pick(HOWS), source: rng.pick(SOURCES) };
    const until = maybe(rng, 0.3, () => time + rng.int(1, 3000));
    if (until !== undefined) record.until = until;
    const from = maybe(rng, 0.4, () => rng.pick(KEYS));
    if (from !== undefined) record.from = from;
    copy.visits.push(record);
  }
  for (let i = rng.int(0, 3); i > 0; i--) copy.aliases.push({ alias: rng.pick(KEYS), key: rng.pick(KEYS) });
  for (let i = rng.int(0, 4); i > 0; i--) copy.removed.push({ key: rng.pick(KEYS), at: someTime(rng) });
  for (let i = rng.int(0, 5); i > 0; i--) {
    const record: Override = { key: rng.chance(0.2) ? `cluster:${rng.pick(KEYS)}` : rng.pick(KEYS) };
    const topic = maybe(rng, 0.6, () => rng.pick(TOPICS));
    if (topic !== undefined) record.topic = topic;
    if (rng.chance(0.2)) record.name = rng.pick(TITLES);
    if (rng.chance(0.2)) record.category = rng.pick(['Fisica', 'Storia']);
    const at = maybe(rng, 0.7, () => T0 + rng.int(0, 3) * SECOND);
    if (at !== undefined) record.at = at;
    copy.overrides.push(record);
  }
  for (let i = rng.int(0, 4); i > 0; i--) {
    const key = rng.chance(0.2) ? 'https://example.net/un-articolo' : rng.pick(KEYS);
    const entry: ReadingEntry = { key, title: rng.pick(TITLES), url: 'https://example.net/un-articolo', category: rng.pick(['', 'Fisica']), savedAt: T0 + rng.int(0, 3) * SECOND };
    const marked = rng.int(0, 2);
    if (marked === 1) entry.readAt = T0 + rng.int(0, 3) * SECOND;
    if (marked === 2) entry.unreadAt = T0 + rng.int(0, 3) * SECOND;
    copy.reading.push(entry);
  }
  return copy;
}

const SEEDS = 300;

describe('mergeRecords, over random copies', () => {
  it('gives the same archive in either order', () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const rng = new Random(`merge-order:${String(seed)}`);
      const a = randomRecords(rng);
      const b = randomRecords(rng);
      expect(mergeRecords(b, a), `seed ${String(seed)}`).toEqual(mergeRecords(a, b));
    }
  });

  it('is idempotent: merging the result with either copy, or with itself, changes nothing', () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const rng = new Random(`merge-twice:${String(seed)}`);
      const a = randomRecords(rng);
      const b = randomRecords(rng);
      const merged = mergeRecords(a, b);
      expect(mergeRecords(merged, a), `seed ${String(seed)}, again with a`).toEqual(merged);
      expect(mergeRecords(b, merged), `seed ${String(seed)}, again with b`).toEqual(merged);
      expect(mergeRecords(merged, merged), `seed ${String(seed)}, with itself`).toEqual(merged);
    }
  });

  it('settles every override and reading-list entry the copies share by the newest, and keeps every removal', () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const rng = new Random(`merge-newest:${String(seed)}`);
      const a = randomRecords(rng);
      const b = randomRecords(rng);
      // Without aliases, records keep their keys, so each can be followed through the merge.
      a.aliases = [];
      b.aliases = [];
      const merged = mergeRecords(a, b);
      const removedAt = new Map(merged.removed.map((r) => [r.key, r.at]));
      for (const removal of [...a.removed, ...b.removed]) expect(removedAt.get(removal.key)).toBeGreaterThanOrEqual(removal.at);
      for (const record of merged.visits) expect(record.time).toBeGreaterThan(removedAt.get(record.page) ?? -Infinity);
      for (const override of merged.overrides) {
        const offered = [...a.overrides, ...b.overrides].filter((o) => o.key === override.key).map((o) => o.at ?? -Infinity);
        expect(override.at ?? -Infinity).toBe(Math.max(...offered));
      }
      for (const entry of merged.reading) {
        const time = (e: ReadingEntry) => Math.max(e.savedAt, e.readAt ?? -Infinity, e.unreadAt ?? -Infinity);
        const offered = [...a.reading, ...b.reading].filter((e) => e.key === entry.key).map(time);
        expect(time(entry)).toBe(Math.max(...offered));
      }
    }
  });
});
