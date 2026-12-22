// Reading sessions (BRIEF.md section 11, PLAN.md task 6.2): the visits split where 30 minutes
// pass with none, each session drawn as the tree of what led to what. Version 1 kept one parent
// per page, so a page read twice, or reached from two places, lost all but one of its trails;
// here every visit is a node of its own.
//
// Pure: the Trails view reads the visits and the facts, and this file only arranges them. Times
// are milliseconds since 1970, so a session over midnight or over a change to daylight saving
// time is cut by the same rule as any other; only the day a session is folded into is local.

import type { Facts, VisitHow } from './types';
import { resolveKey } from './visits';

/** Visits further apart than this are in different sessions. Exactly this far apart, they are in one. */
export const SESSION_GAP_MS = 30 * 60_000;

/**
 * How far back the origin of a visit that followed a link is looked for when none was recorded:
 * the inferred trails of the graph (`GRAPH_PARAMS.inferWindowMs`, BRIEF.md section 10).
 */
export const INFER_WINDOW_MS = 30 * 60_000;

/** The ways of arriving that follow a link: the only visits whose origin is inferred, as in the graph. */
const FOLLOWED: ReadonlySet<VisitHow> = new Set<VisitHow>(['link', 'newtab']);

/** What a session needs of a visit. */
export interface SessionVisit {
  id?: number;
  page: string;
  time: number;
  from?: string;
  how: VisitHow;
}

/**
 * How a visit joins its session's tree. `start`: nothing led to it that the archive knows of.
 * `recorded`: its origin was recorded and was visited earlier in the session. `inferred`: no origin
 * was recorded, and a page visited in the 30 minutes before links to it. `outside`: its recorded
 * origin was not visited earlier in the session.
 */
export type StepKind = 'start' | 'recorded' | 'inferred' | 'outside';

export interface TrailNode<V extends SessionVisit = SessionVisit> {
  visit: V;
  step: StepKind;
  /** The visits this one led to, in time order. */
  children: TrailNode<V>[];
}

export interface Session<V extends SessionVisit = SessionVisit> {
  /** The first visit's time. */
  start: number;
  /** The last visit's time. */
  end: number;
  /** In time order. */
  visits: readonly V[];
  /** The visits nothing in the session led to, in time order; every other visit is below one. */
  roots: TrailNode<V>[];
  /** How many different pages were visited. */
  pages: number;
}

/** Whether page `from`'s article links to page `to`. */
export type LinksTo = (from: string, to: string) => boolean;

/** Time order, ties in a fixed order, so that the same visits always give the same sessions. */
export function byTime(a: SessionVisit, b: SessionVisit): number {
  return a.time - b.time || (a.page < b.page ? -1 : a.page > b.page ? 1 : 0) || (a.id ?? 0) - (b.id ?? 0);
}

/**
 * `visits` with their page and origin resolved through `aliases` (alias key to the key it now
 * points to), as the graph reads them. Merging a redirect into its target moves the redirect's
 * visits but leaves the visits that came from it naming it (`mergePages`); unresolved, such a
 * visit would not find its origin in the session and would lose its branch. A visit with nothing
 * to resolve is returned as it is.
 */
export function resolveVisits<V extends SessionVisit>(visits: readonly V[], aliases: ReadonlyMap<string, string>): V[] {
  if (aliases.size === 0) return [...visits];
  return visits.map((visit) => {
    const page = aliases.has(visit.page) ? resolveKey(visit.page, aliases) : visit.page;
    const from = visit.from !== undefined && aliases.has(visit.from) ? resolveKey(visit.from, aliases) : visit.from;
    return page === visit.page && from === visit.from ? visit : { ...visit, page, from };
  });
}

/** `visits`, in time order, split where more than `gap` ms pass between one visit and the next. */
export function splitSessions<V extends SessionVisit>(visits: readonly V[], gap = SESSION_GAP_MS): V[][] {
  const sorted = [...visits].sort(byTime);
  const sessions: V[][] = [];
  let current: V[] = [];
  let last = -Infinity;
  for (const visit of sorted) {
    if (current.length > 0 && visit.time - last > gap) {
      sessions.push(current);
      current = [];
    }
    current.push(visit);
    last = visit.time;
  }
  if (current.length > 0) sessions.push(current);
  return sessions;
}

/**
 * The tree of one session's visits, given in time order. A visit hangs below the most recent
 * earlier visit to the page it came from; with no recorded origin, a visit that followed a link
 * hangs below the most recent page visited in the 30 minutes before that links to it, as the
 * graph infers its trails, and is marked inferred. A parent is always strictly earlier, so the
 * tree has no cycle.
 */
export function sessionOf<V extends SessionVisit>(visits: readonly V[], linksTo?: LinksTo, window = INFER_WINDOW_MS): Session<V> {
  const nodes: TrailNode<V>[] = [];
  const roots: TrailNode<V>[] = [];
  visits.forEach((visit, index) => {
    const node: TrailNode<V> = { visit, step: 'start', children: [] };
    nodes.push(node);
    let parent: TrailNode<V> | undefined;
    if (visit.from !== undefined) {
      for (let i = index - 1; i >= 0; i--) {
        const before = nodes[i];
        if (before !== undefined && before.visit.time < visit.time && before.visit.page === visit.from) {
          parent = before;
          break;
        }
      }
      node.step = parent === undefined ? 'outside' : 'recorded';
    } else if (linksTo !== undefined && FOLLOWED.has(visit.how)) {
      const earliest = visit.time - window;
      for (let i = index - 1; i >= 0; i--) {
        const before = nodes[i];
        if (before === undefined || before.visit.time < earliest) break;
        if (before.visit.time === visit.time || before.visit.page === visit.page) continue;
        if (linksTo(before.visit.page, visit.page)) {
          parent = before;
          node.step = 'inferred';
          break;
        }
      }
    }
    if (parent === undefined) roots.push(node);
    else parent.children.push(node);
  });
  const first = visits[0];
  const last = visits[visits.length - 1];
  return {
    start: first?.time ?? 0,
    end: last?.time ?? 0,
    visits,
    roots,
    pages: new Set(visits.map((visit) => visit.page)).size,
  };
}

/** Every session of `visits`, newest first. */
export function sessionsOf<V extends SessionVisit>(visits: readonly V[], linksTo?: LinksTo): Session<V>[] {
  return splitSessions(visits)
    .map((group) => sessionOf(group, linksTo))
    .reverse();
}

/**
 * The sessions of visits read from the newest back, a stretch of time at a time. `pending` holds
 * every visit read so far that is not in a complete session, in any order; every visit at or after
 * `readFrom` has been read; `exhausted` says nothing older is left. All the sessions found but the
 * oldest are complete; the oldest is complete too when nothing older is left, or when the stretch
 * already read before it is at least the gap long, so that no older visit can join it.
 */
export function takeComplete<V extends SessionVisit>(
  pending: readonly V[],
  readFrom: number,
  exhausted: boolean,
  gap = SESSION_GAP_MS,
): { complete: V[][]; pending: V[] } {
  const groups = splitSessions(pending, gap);
  const oldest = groups[0];
  if (oldest === undefined) return { complete: [], pending: [] };
  const oldestComplete = exhausted || (oldest[0]?.time ?? 0) - readFrom >= gap;
  const complete = (oldestComplete ? groups : groups.slice(1)).reverse();
  return { complete, pending: oldestComplete ? [] : oldest };
}

/**
 * Whether one page's article links to another, through the hashes of the titles the first links
 * to and of the names of the second, as the graph finds its links. A page without facts links to
 * nothing.
 */
export function linksThrough(factsOf: (key: string) => Pick<Facts, 'linkHashes' | 'titleHashes'> | undefined): LinksTo {
  const linked = new Map<string, Set<number>>();
  return (from, to) => {
    const target = factsOf(to);
    if (target === undefined || target.titleHashes.length === 0) return false;
    let hashes = linked.get(from);
    if (hashes === undefined) {
      hashes = new Set(factsOf(from)?.linkHashes ?? []);
      linked.set(from, hashes);
    }
    for (const hash of target.titleHashes) if (hashes.has(hash)) return true;
    return false;
  };
}

const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** The day `time` falls on, as `YYYY-MM-DD`, in `timeZone` (an IANA name), by default the browser's own. */
export function dayKey(time: number, timeZone?: string): string {
  const name = timeZone ?? '';
  let format = dayFormats.get(name);
  if (format === undefined) {
    format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFormats.set(name, format);
  }
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const part of format.formatToParts(time)) parts[part.type] = part.value;
  return `${parts.year ?? ''}-${parts.month ?? ''}-${parts.day ?? ''}`;
}

/** What the Trails view lists: a session of more than one page, or a day's sessions of one page each, folded together. */
export type TrailItem<V extends SessionVisit = SessionVisit> =
  | { kind: 'session'; key: string; session: Session<V> }
  | { kind: 'day'; key: string; day: string; sessions: Session<V>[] };

/**
 * `sessions`, newest first, as the view lists them: the sessions of one page are folded together
 * by the day they started on, at the place of the day's newest one, and keep their own order
 * inside the fold. `dayOf` names the day of a time, by default the browser's (`dayKey`); the view
 * gives one that remembers, since the sessions are folded again at each batch read.
 */
export function foldByDay<V extends SessionVisit>(sessions: readonly Session<V>[], dayOf: (time: number) => string = (time) => dayKey(time)): TrailItem<V>[] {
  const items: TrailItem<V>[] = [];
  const days = new Map<string, Session<V>[]>();
  for (const session of sessions) {
    if (session.pages > 1) {
      const first = session.visits[0];
      items.push({ kind: 'session', key: `s${String(session.start)}:${first?.page ?? ''}`, session });
      continue;
    }
    const day = dayOf(session.start);
    const folded = days.get(day);
    if (folded !== undefined) {
      folded.push(session);
      continue;
    }
    const fresh = [session];
    days.set(day, fresh);
    items.push({ kind: 'day', key: `d${day}`, day, sessions: fresh });
  }
  return items;
}
