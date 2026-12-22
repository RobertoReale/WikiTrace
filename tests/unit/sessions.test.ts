import { describe, expect, it } from 'vitest';
import {
  dayKey,
  foldByDay,
  linksThrough,
  resolveVisits,
  SESSION_GAP_MS,
  sessionOf,
  sessionsOf,
  splitSessions,
  takeComplete,
  type LinksTo,
  type SessionVisit,
  type TrailNode,
} from '../../src/core/sessions';
import type { VisitHow } from '../../src/core/types';

const MINUTE = 60_000;
const T0 = Date.UTC(2026, 4, 12, 9, 0, 0);
const ROME = 'Europe/Rome';
const inRome = (time: number): string => dayKey(time, ROME);

function visit(page: string, time: number, how: VisitHow = 'link', from?: string): SessionVisit {
  return from === undefined ? { page, time, how } : { page, time, how, from };
}

/** A tree as nested `page@minutes` labels, with the step of each node that is not a root. */
function shape(nodes: readonly TrailNode[], t0 = T0): unknown[] {
  return nodes.map((node) => {
    const label = `${node.visit.page}@${String((node.visit.time - t0) / MINUTE)}${node.step === 'start' ? '' : `:${node.step}`}`;
    return node.children.length === 0 ? label : { [label]: shape(node.children, t0) };
  });
}

/** Rome's wall clock, for the visits of a test, as UTC milliseconds through the offset it had then. */
function rome(iso: string, offsetHours: number): number {
  return Date.parse(`${iso}Z`) - offsetHours * 3_600_000;
}

const linksFrom = (links: Record<string, readonly string[]>): LinksTo => (from, to) => links[from]?.includes(to) ?? false;

describe('the gap', () => {
  it('keeps visits exactly 30 minutes apart in one session and splits them a millisecond later', () => {
    const visits = [
      visit('a', T0),
      visit('b', T0 + 30 * MINUTE),
      visit('c', T0 + 60 * MINUTE + 1),
      visit('d', T0 + 61 * MINUTE),
    ];
    expect(splitSessions(visits).map((group) => group.map((v) => v.page))).toEqual([['a', 'b'], ['c', 'd']]);
  });

  it('measures the gap from the previous visit, not from the start, so a long session stays whole', () => {
    const visits = Array.from({ length: 10 }, (_, i) => visit(`p${String(i)}`, T0 + i * 25 * MINUTE));
    expect(splitSessions(visits)).toHaveLength(1);
  });

  it('sorts the visits first, and lists the sessions newest first', () => {
    const visits = [visit('late', T0 + 3 * 60 * MINUTE), visit('early', T0), visit('early2', T0 + MINUTE)];
    const sessions = sessionsOf(visits);
    expect(sessions.map((s) => s.visits.map((v) => v.page))).toEqual([['late'], ['early', 'early2']]);
    expect(sessions[1]).toMatchObject({ start: T0, end: T0 + MINUTE, pages: 2 });
  });

  it('gives no session for no visit', () => {
    expect(sessionsOf([])).toEqual([]);
    expect(SESSION_GAP_MS).toBe(30 * MINUTE);
  });
});

describe('the tree', () => {
  it('branches where one page led to several', () => {
    const session = sessionOf([
      visit('a', T0, 'typed'),
      visit('b', T0 + 1 * MINUTE, 'link', 'a'),
      visit('c', T0 + 2 * MINUTE, 'newtab', 'a'),
      visit('d', T0 + 3 * MINUTE, 'link', 'b'),
      visit('e', T0 + 4 * MINUTE, 'link', 'c'),
    ]);
    expect(shape(session.roots)).toEqual([
      { 'a@0': [{ 'b@1:recorded': ['d@3:recorded'] }, { 'c@2:recorded': ['e@4:recorded'] }] },
    ]);
  });

  it('keeps each visit of a page visited twice, and hangs what followed below the visit before it', () => {
    const session = sessionOf([
      visit('a', T0, 'typed'),
      visit('b', T0 + 1 * MINUTE, 'link', 'a'),
      visit('a', T0 + 2 * MINUTE, 'link', 'b'),
      visit('c', T0 + 3 * MINUTE, 'link', 'a'),
    ]);
    expect(shape(session.roots)).toEqual([{ 'a@0': [{ 'b@1:recorded': [{ 'a@2:recorded': ['c@3:recorded'] }] }] }]);
    expect(session.visits).toHaveLength(4);
    expect(session.pages).toBe(3);
  });

  it('starts a new root for a visit with nothing before it, and marks one whose origin is not in the session', () => {
    const session = sessionOf([visit('a', T0, 'typed'), visit('b', T0 + MINUTE, 'typed'), visit('c', T0 + 2 * MINUTE, 'link', 'gone')]);
    expect(shape(session.roots)).toEqual(['a@0', 'b@1', 'c@2:outside']);
  });

  it('never hangs a visit below a later or simultaneous visit of its origin', () => {
    const session = sessionOf([visit('b', T0, 'link', 'a'), visit('a', T0 + MINUTE, 'typed')]);
    expect(shape(session.roots)).toEqual(['b@0:outside', 'a@1']);
  });

  it('infers the origin of a visit that followed a link from the most recent page that links to it, and marks it', () => {
    const links = linksFrom({ a: ['x'], b: ['x'], c: [] });
    const session = sessionOf(
      [visit('a', T0, 'typed'), visit('b', T0 + 1 * MINUTE, 'typed'), visit('c', T0 + 2 * MINUTE, 'typed'), visit('x', T0 + 3 * MINUTE, 'newtab')],
      links,
    );
    expect(shape(session.roots)).toEqual(['a@0', { 'b@1': ['x@3:inferred'] }, 'c@2']);
  });

  it('infers nothing for a visit typed in, one with a recorded origin, or a page further back than 30 minutes', () => {
    const links = linksFrom({ a: ['x', 'y', 'z'] });
    const session = sessionOf(
      [
        visit('a', T0, 'typed'),
        visit('m1', T0 + 20 * MINUTE, 'typed'),
        visit('x', T0 + 25 * MINUTE, 'typed'),
        visit('y', T0 + 26 * MINUTE, 'link', 'm1'),
        visit('m2', T0 + 45 * MINUTE, 'typed'),
        visit('z', T0 + 30 * MINUTE + 31 * MINUTE, 'link'),
      ],
      links,
    );
    expect(shape(session.roots)).toEqual(['a@0', { 'm1@20': ['y@26:recorded'] }, 'x@25', 'm2@45', 'z@61']);
    // Exactly 30 minutes back is still inside the window.
    const edge = sessionOf([visit('a', T0, 'typed'), visit('z', T0 + 30 * MINUTE, 'link')], links);
    expect(shape(edge.roots)).toEqual([{ 'a@0': ['z@30:inferred'] }]);
  });

  it('infers nothing without facts to read the links from', () => {
    const session = sessionOf([visit('a', T0, 'typed'), visit('x', T0 + MINUTE, 'link')]);
    expect(shape(session.roots)).toEqual(['a@0', 'x@1']);
  });
});

describe('origins named by an alias', () => {
  it('hangs a visit whose origin is a merged redirect below the visit to the page the redirect points to', () => {
    // `mergePages` moved the redirect's visit to its target and left the next visit's `from` naming the redirect.
    const stored = [visit('target', T0, 'typed'), visit('b', T0 + MINUTE, 'link', 'redirect'), visit('c', T0 + 2 * MINUTE, 'link', 'old')];
    const aliases = new Map([['redirect', 'target'], ['old', 'redirect']]);
    expect(shape(sessionOf(stored).roots)).toEqual(['target@0', 'b@1:outside', 'c@2:outside']);
    const resolved = resolveVisits(stored, aliases);
    expect(shape(sessionOf(resolved).roots)).toEqual([{ 'target@0': ['b@1:recorded', 'c@2:recorded'] }]);
    // The page a visit names is resolved too, and a visit with nothing to resolve is the same object.
    expect(resolveVisits([visit('old', T0)], aliases)[0]?.page).toBe('target');
    expect(resolved[0]).toBe(stored[0]);
  });
});

describe('links read from the facts', () => {
  it('finds a link through the title hashes of the page linked to', () => {
    const facts = new Map([
      ['a', { linkHashes: new Float64Array([11, 22]), titleHashes: new Float64Array([1]) }],
      ['b', { linkHashes: new Float64Array([]), titleHashes: new Float64Array([33, 22]) }],
      ['c', { linkHashes: new Float64Array([1]), titleHashes: new Float64Array([44]) }],
    ]);
    const links = linksThrough((key) => facts.get(key));
    expect(links('a', 'b')).toBe(true);
    expect(links('b', 'a')).toBe(false);
    expect(links('c', 'a')).toBe(true);
    expect(links('a', 'c')).toBe(false);
    expect(links('nofacts', 'a')).toBe(false);
    expect(links('a', 'nofacts')).toBe(false);
  });
});

describe('midnight and daylight saving time', () => {
  it('keeps a session over midnight whole, and folds a one-page session into the day it started', () => {
    const before = rome('2026-05-12T23:50:00', 2);
    const after = rome('2026-05-13T00:10:00', 2);
    const sessions = sessionsOf([visit('a', before, 'typed'), visit('b', after, 'link', 'a')]);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.end).toBe(after);

    const one = sessionsOf([
      visit('n', rome('2026-05-12T23:50:00', 2), 'typed'),
      visit('n', rome('2026-05-13T00:15:00', 2), 'typed'),
      visit('m', rome('2026-05-12T21:00:00', 2), 'typed'),
      visit('k', rome('2026-05-13T09:00:00', 2), 'typed'),
    ]);
    const items = foldByDay(one, inRome);
    expect(items.map((item) => (item.kind === 'day' ? [item.day, item.sessions.map((s) => s.visits.length)] : item.kind))).toEqual([
      ['2026-05-13', [1]],
      ['2026-05-12', [2, 1]],
    ]);
  });

  it('measures the gap in real time when the clocks go forward', () => {
    // 29 March 2026: Rome's clocks go from 02:00 to 03:00. 01:50 and 03:10 are 20 minutes apart.
    const a = rome('2026-03-29T01:50:00', 1);
    const b = rome('2026-03-29T03:10:00', 2);
    expect(b - a).toBe(20 * MINUTE);
    expect(sessionsOf([visit('a', a, 'typed'), visit('b', b, 'link', 'a')])).toHaveLength(1);
    // 01:20 and 03:00 are 40 minutes apart, though 100 by the wall clock.
    expect(sessionsOf([visit('a', rome('2026-03-29T01:20:00', 1), 'typed'), visit('b', rome('2026-03-29T03:00:00', 2), 'typed')])).toHaveLength(2);
  });

  it('keeps the order and the session when the clocks go back, and folds a 25-hour day into one', () => {
    // 25 October 2026: Rome's clocks go from 03:00 back to 02:00. 02:50 summer time comes before 02:10 winter time.
    const first = rome('2026-10-25T02:50:00', 2);
    const second = rome('2026-10-25T02:10:00', 1);
    expect(second - first).toBe(20 * MINUTE);
    const sessions = sessionsOf([visit('b', second, 'link', 'a'), visit('a', first, 'typed')]);
    expect(sessions).toHaveLength(1);
    expect(shape(sessions[0]?.roots ?? [], first)).toEqual([{ 'a@0': ['b@20:recorded'] }]);

    const day = sessionsOf([
      visit('p', rome('2026-10-25T00:30:00', 2), 'typed'),
      visit('q', rome('2026-10-25T23:30:00', 1), 'typed'),
      visit('r', rome('2026-10-26T00:30:00', 1), 'typed'),
      visit('s', rome('2026-10-24T23:30:00', 2), 'typed'),
    ]);
    const items = foldByDay(day, inRome);
    expect(items.map((item) => (item.kind === 'day' ? [item.day, item.sessions.map((s) => s.visits[0]?.page)] : item.kind))).toEqual([
      ['2026-10-26', ['r']],
      ['2026-10-25', ['q', 'p']],
      ['2026-10-24', ['s']],
    ]);
  });

  it('names the day in the time zone given', () => {
    const time = Date.UTC(2026, 4, 12, 22, 30);
    expect(dayKey(time, ROME)).toBe('2026-05-13');
    expect(dayKey(time, 'UTC')).toBe('2026-05-12');
    expect(dayKey(time, 'America/New_York')).toBe('2026-05-12');
  });
});

describe('folding', () => {
  it('lists sessions of several pages as they are, between the folds of the days of one-page sessions', () => {
    const sessions = sessionsOf([
      visit('a', T0, 'typed'),
      visit('b', T0 + 2 * 60 * MINUTE, 'typed'),
      visit('c', T0 + 2 * 60 * MINUTE + MINUTE, 'link', 'b'),
      visit('d', T0 + 4 * 60 * MINUTE, 'typed'),
    ]);
    const items = foldByDay(sessions, inRome);
    expect(items.map((item) => item.kind)).toEqual(['day', 'session']);
    const [fold] = items;
    expect(fold?.kind === 'day' ? fold.sessions.map((s) => s.visits[0]?.page) : []).toEqual(['d', 'a']);
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  });
});

describe('reading from the newest back', () => {
  /** A seeded walk of visits over a few days, with gaps both sides of 30 minutes and ties. */
  function walk(seed: number, count: number): SessionVisit[] {
    let state = seed;
    const next = (): number => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state / 2_147_483_648;
    };
    const visits: SessionVisit[] = [];
    let time = T0;
    for (let i = 0; i < count; i++) {
      const r = next();
      time += r < 0.1 ? 0 : r < 0.7 ? Math.floor(next() * 10 * MINUTE) : r < 0.85 ? 30 * MINUTE : Math.floor(next() * 5 * 60 * MINUTE);
      visits.push({ id: i, page: `p${String(Math.floor(next() * 40))}`, time, how: 'link' });
    }
    return visits;
  }

  it('finds the same sessions, in the same order, whatever the stretches read', () => {
    for (const [seed, span] of [[1, 7 * MINUTE], [2, 31 * MINUTE], [3, 3 * 60 * MINUTE], [4, 29 * MINUTE]] as const) {
      const visits = walk(seed, 400);
      const whole = splitSessions(visits).reverse();
      const newest = Math.max(...visits.map((v) => v.time));
      const oldest = Math.min(...visits.map((v) => v.time));
      let readFrom = newest + 1;
      let pending: SessionVisit[] = [];
      const found: SessionVisit[][] = [];
      let exhausted = false;
      while (!exhausted) {
        const to = readFrom;
        readFrom -= span;
        exhausted = readFrom <= oldest;
        const read = visits.filter((v) => v.time >= readFrom && v.time < to);
        const step = takeComplete([...pending, ...read], readFrom, exhausted);
        found.push(...step.complete);
        pending = step.pending;
      }
      expect(pending).toEqual([]);
      expect(found).toEqual(whole);
    }
  });

  it('holds back the oldest session until the stretch before it is the gap long', () => {
    const visits = [visit('a', T0), visit('b', T0 + 60 * MINUTE)];
    expect(takeComplete(visits, T0 - 10 * MINUTE, false)).toEqual({ complete: [[visits[1]]], pending: [visits[0]] });
    expect(takeComplete(visits, T0 - 30 * MINUTE, false).pending).toEqual([]);
    expect(takeComplete(visits, T0, true).complete).toEqual([[visits[1]], [visits[0]]]);
    expect(takeComplete([], T0, false)).toEqual({ complete: [], pending: [] });
  });
});
