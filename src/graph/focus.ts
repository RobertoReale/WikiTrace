// Focus (BRIEF.md section 11, PLAN.md task 5.5): one subject and its surroundings, the subjects
// one or two steps away in the graph, at most `FOCUS_PARAMS.maxSubjects` with the subject itself.
//
// Which neighbours are kept is decided by weight, the strength of each one's tie to the subject:
//
// - one step away: the weights of the edges between the two, added up (a trail each way and a
//   link are three edges between the same two subjects);
// - two steps away: the strongest path through a neighbour one step away, a path being as strong
//   as its weaker edge. A subject two steps away is therefore never heavier than the neighbour it
//   is reached through, and ties go to the nearer subject, so a subject two steps away is never
//   kept without the neighbour that leads to it.
//
// The rest are counted, so that the view can say how many are hidden.
//
// Placing the subjects is a layout, so it runs in the graph worker (PLAN.md section 2, invariant
// 4): the subject in the centre, the neighbours one step away on a ring around it, those two steps
// away on a ring outside, each beside the neighbour it is reached through. Every neighbour one
// step away gets an arc of the circle as wide as the subjects it leads to need, so a subject two
// steps away sits in its parent's arc. Pure and deterministic (invariant 6): the same build gives
// the same picture.

import type { GraphBuild } from './build';
import { FOCUS_PARAMS, type FocusParams } from './params';

/** How far from the subject in the centre Focus reaches. */
export type FocusSteps = 1 | 2;

export interface FocusSubject {
  id: string;
  /** 0 for the subject in the centre, else how many steps away it is. */
  steps: 0 | 1 | 2;
  /** The strength of its tie to the subject in the centre; 0 for that subject itself. */
  weight: number;
  /** For a subject two steps away, the neighbour one step away it is reached through. */
  via?: string;
}

export interface FocusCounts {
  /** Subjects one step away. */
  one: number;
  /** Subjects two steps away; 0 when Focus reaches one step only. */
  two: number;
}

export interface Focus {
  centre: string;
  steps: FocusSteps;
  /** The subjects shown: the one in the centre first, then its neighbours, the heaviest first. */
  subjects: FocusSubject[];
  /** The indices in `GraphBuild.edges` of the edges between two subjects shown, in the build's order. */
  edges: number[];
  /** x then y of each subject, in the order of `subjects`. */
  xy: Float32Array;
  /** The neighbours there are at each distance. */
  found: FocusCounts;
  /** Those shown: the others are hidden by the limit. */
  shown: FocusCounts;
}

/** Each subject's neighbours, with the weights of the edges between them added up. */
type Adjacency = Map<string, Map<string, number>>;

/** What Focus reads of a build. */
export type FocusInput = Pick<GraphBuild, 'nodes' | 'edges'>;

const adjacencies = new WeakMap<FocusInput, Adjacency>();

/** The build's edges as neighbours, worked out once per build: Focus moves from subject to subject in one build. */
function adjacencyOf(build: FocusInput): Adjacency {
  const known = adjacencies.get(build);
  if (known) return known;
  const adjacency: Adjacency = new Map();
  const add = (a: string, b: string, weight: number): void => {
    let row = adjacency.get(a);
    if (!row) {
      row = new Map();
      adjacency.set(a, row);
    }
    row.set(b, (row.get(b) ?? 0) + weight);
  };
  for (const edge of build.edges) {
    if (edge.source === edge.target) continue;
    add(edge.source, edge.target, edge.weight);
    add(edge.target, edge.source, edge.weight);
  }
  adjacencies.set(build, adjacency);
  return adjacency;
}

/** Heaviest first; then the nearer; then in id order, so that the order is total. */
function byWeight(a: FocusSubject, b: FocusSubject): number {
  if (a.weight !== b.weight) return b.weight - a.weight;
  if (a.steps !== b.steps) return a.steps - b.steps;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * `centre` and its neighbours up to `steps` away in `build`, the heaviest kept up to the limit
 * and placed around it; null when the build has no such subject.
 */
export function focusOn(build: FocusInput, centre: string, steps: FocusSteps, params: FocusParams = FOCUS_PARAMS): Focus | null {
  if (!build.nodes.some((node) => node.id === centre)) return null;
  const adjacency = adjacencyOf(build);
  const first = adjacency.get(centre) ?? new Map<string, number>();

  const ones: FocusSubject[] = [...first].map(([id, weight]) => ({ id, steps: 1, weight }));
  ones.sort(byWeight);
  const twos = new Map<string, FocusSubject>();
  if (steps === 2) {
    // Through each neighbour in order, so that of two equally strong paths the one through the heavier neighbour wins.
    for (const one of ones) {
      for (const [id, weight] of adjacency.get(one.id) ?? []) {
        if (id === centre || first.has(id)) continue;
        const strength = Math.min(one.weight, weight);
        const known = twos.get(id);
        if (!known || strength > known.weight) twos.set(id, { id, steps: 2, weight: strength, via: one.id });
      }
    }
  }

  const neighbours = [...ones, ...twos.values()].sort(byWeight);
  const kept = neighbours.slice(0, Math.max(0, params.maxSubjects - 1));
  const subjects: FocusSubject[] = [{ id: centre, steps: 0, weight: 0 }, ...kept];
  const shownIds = new Set(subjects.map((subject) => subject.id));
  const edges: number[] = [];
  build.edges.forEach((edge, i) => {
    if (shownIds.has(edge.source) && shownIds.has(edge.target)) edges.push(i);
  });

  return {
    centre,
    steps,
    subjects,
    edges,
    xy: placeAround(subjects, params),
    found: { one: ones.length, two: twos.size },
    shown: { one: kept.filter((s) => s.steps === 1).length, two: kept.filter((s) => s.steps === 2).length },
  };
}

/**
 * The subject in the centre at the origin; the neighbours one step away on a ring, each in an arc
 * as wide as the subjects two steps away it leads to need; those on the ring outside, in their
 * parent's arc. Ring by ring, the subjects are in the order of `subjects`, the heaviest first,
 * clockwise from the top.
 */
function placeAround(subjects: readonly FocusSubject[], params: FocusParams): Float32Array {
  const xy = new Float32Array(subjects.length * 2);
  const index = new Map(subjects.map((subject, i) => [subject.id, i]));
  const ones = subjects.filter((subject) => subject.steps === 1);
  const children = new Map<string, number[]>(ones.map((one) => [one.id, []]));
  subjects.forEach((subject, i) => {
    if (subject.steps === 2 && subject.via !== undefined) children.get(subject.via)?.push(i);
  });
  // Each neighbour one step away has as many shares of the circle as the subjects it leads to, and at least one.
  const shares = ones.map((one) => Math.max(1, children.get(one.id)?.length ?? 0));
  const total = shares.reduce((sum, share) => sum + share, 0);
  if (total === 0) return xy;
  // The narrowest arc, one share, still leaves `spacing` between two subjects on either ring.
  const inner = Math.max(params.firstRadius, (total * params.spacing) / (2 * Math.PI));
  const outer = inner + params.ringGap;
  const put = (i: number, radius: number, angle: number): void => {
    xy[2 * i] = radius * Math.cos(angle);
    xy[2 * i + 1] = radius * Math.sin(angle);
  };
  const share = (2 * Math.PI) / total;
  let start = Math.PI / 2;
  ones.forEach((one, k) => {
    const width = (shares[k] ?? 1) * share;
    const i = index.get(one.id);
    if (i !== undefined) put(i, inner, start - width / 2);
    const under = children.get(one.id) ?? [];
    under.forEach((child, j) => {
      put(child, outer, start - (j + 0.5) * share);
    });
    start -= width;
  });
  return xy;
}
