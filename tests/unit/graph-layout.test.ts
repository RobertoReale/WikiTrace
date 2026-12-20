// Layout (BRIEF.md section 12, PLAN.md task 4.3): clusters placed first as discs that do not
// overlap, subjects around their cluster, ForceAtlas2 in steps; from saved positions, new subjects
// at their neighbours' average and old ones held near their place. The same build always gives the
// same positions (PLAN.md section 2, invariant 6), and no position is ever NaN.

import { describe, expect, it } from 'vitest';
import type { Archive } from '../../src/core/types';
import { buildGraph, type GraphBuild, type GraphEdge, type GraphNode } from '../../src/graph/build';
import { clusterGraph, type Clustering } from '../../src/graph/clusters';
import { layoutGraph, positionsById, startLayout, type LayoutClusters, type Point, type SavedPositions } from '../../src/graph/layout';
import { LAYOUT_PARAMS } from '../../src/graph/params';
import { Random, archivePreset } from '../fixtures/archive';

// A whole layout of `medium` takes a few seconds; with every other file running, several times that.
const SLOW = 180_000;

// ---------------------------------------------------------------------------------------------
// Helpers

function allFinite(xy: Float32Array): boolean {
  return xy.every((value) => Number.isFinite(value));
}

function distinctPoints(xy: Float32Array): number {
  const points = new Set<string>();
  for (let i = 0; i < xy.length; i += 2) points.add(`${String(xy[i])},${String(xy[i + 1])}`);
  return points.size;
}

function pointAt(xy: Float32Array, i: number): Point {
  return { x: xy[2 * i] ?? Number.NaN, y: xy[2 * i + 1] ?? Number.NaN };
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function width(xy: Float32Array): number {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < xy.length; i += 2) {
    min = Math.min(min, xy[i] ?? 0);
    max = Math.max(max, xy[i] ?? 0);
  }
  return max - min;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/** How far each node with a saved position is from it. */
function movements(ids: readonly string[], xy: Float32Array, saved: SavedPositions): number[] {
  const moves: number[] = [];
  ids.forEach((id, i) => {
    const point = saved.get(id);
    if (point !== undefined) moves.push(distance(pointAt(xy, i), point));
  });
  return moves;
}

/** Each cluster's centre, as the mean of its members' positions, and how far its furthest member is from it. */
function discs(ids: readonly string[], xy: Float32Array, clustering: Clustering): Map<string, { centre: Point; radius: number }> {
  const index = new Map(ids.map((id, i) => [id, i]));
  const result = new Map<string, { centre: Point; radius: number }>();
  for (const cluster of clustering.clusters) {
    const points = cluster.members.map((member) => pointAt(xy, index.get(member) ?? -1));
    const centre = { x: points.reduce((sum, p) => sum + p.x, 0) / points.length, y: points.reduce((sum, p) => sum + p.y, 0) / points.length };
    result.set(cluster.id, { centre, radius: Math.max(...points.map((p) => distance(p, centre))) });
  }
  return result;
}

/** The archive without `share` of its pages, picked at random, with their visits, facts and aliases. */
function withoutPages(archive: Archive, share: number, seed: number): Archive {
  const rng = new Random(seed);
  const keys = archive.pages.map((page) => page.key).sort();
  const left = new Set(rng.sample(keys, Math.round(keys.length * share)));
  return {
    ...archive,
    pages: archive.pages.filter((page) => !left.has(page.key)),
    visits: archive.visits.filter((visit) => !left.has(visit.page)),
    facts: archive.facts.filter((record) => !left.has(record.key)),
    aliases: archive.aliases.filter((alias) => !left.has(alias.key)),
  };
}

/** A build of nodes `ids` and `link` edges between the given pairs: the layout reads only ids, edges and weights. */
function handMade(ids: readonly string[], pairs: readonly [string, string][] = []): GraphBuild {
  const nodes: GraphNode[] = [...ids].sort().map((id) => ({ id, label: id, pages: [`wiki:it:${id}`], sites: ['wikipedia'], visits: 1, firstVisit: 0, lastVisit: 0 }));
  const edges: GraphEdge[] = pairs.map(([a, b]) => ({ type: 'link', source: a < b ? a : b, target: a < b ? b : a, weight: 1, reason: { both: false } }));
  const zero = { trail: 0, link: 0, about: 0, shared: 0 };
  return {
    nodes,
    edges,
    counts: { subjects: nodes.length, shownSubjects: nodes.length, otherPages: 0, edgesFound: zero, edgesOfHiddenSubjects: zero, edgesPruned: zero, edgesOverCap: zero, edgesShown: zero },
  };
}

function oneCluster(ids: readonly string[]): LayoutClusters {
  return [{ id: 'cluster:all', members: [...ids] }];
}

function names(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}${String(i + 1)}`);
}

// ---------------------------------------------------------------------------------------------
// The medium preset

describe('the medium preset', () => {
  let cache: { archive: Archive; build: GraphBuild; clustering: Clustering } | undefined;
  const medium = (): { archive: Archive; build: GraphBuild; clustering: Clustering } => {
    if (cache !== undefined) return cache;
    const { archive } = archivePreset('medium');
    const build = buildGraph(archive);
    cache = { archive, build, clustering: clusterGraph(build, archive) };
    return cache;
  };

  it(
    'lays out the same archive the same way every time, however its steps are taken, and no position is ever NaN',
    () => {
      const { build, clustering } = medium();
      const whole = layoutGraph(build, clustering.clusters);

      // A second archive generated from the same seed, read after every step as the worker will.
      const { archive } = archivePreset('medium');
      const again = buildGraph(archive);
      const run = startLayout(again, clusterGraph(again, archive).clusters);
      expect(run.refining).toBe(false);
      expect(run.total).toBe(LAYOUT_PARAMS.iterations);
      expect(allFinite(run.positions())).toBe(true);
      let steps = 0;
      while (!run.finished) {
        run.step();
        steps++;
        expect(allFinite(run.positions())).toBe(true);
      }
      expect(run.completed).toBe(run.total);
      expect(steps).toBe(Math.ceil(LAYOUT_PARAMS.iterations / LAYOUT_PARAMS.stepIterations));
      expect(run.ids).toEqual(build.nodes.map((node) => node.id));
      expect(run.positions()).toEqual(whole);
      expect(distinctPoints(whole)).toBe(build.nodes.length);
    },
    SLOW,
  );

  it("after the first placement alone, puts subjects on average nearer their own cluster's centre than any other", () => {
    const { build, clustering } = medium();
    const run = startLayout(build, clustering.clusters);
    expect(run.completed).toBe(0);
    const xy = run.positions();
    expect(allFinite(xy)).toBe(true);
    const centres = discs(run.ids, xy, clustering);
    let own = 0;
    let other = 0;
    let nearer = 0;
    run.ids.forEach((id, i) => {
      const point = pointAt(xy, i);
      const mine = clustering.clusterOf.get(id);
      let toOwn = Infinity;
      let toOther = Infinity;
      for (const [cluster, disc] of centres) {
        if (cluster === mine) toOwn = distance(point, disc.centre);
        else toOther = Math.min(toOther, distance(point, disc.centre));
      }
      own += toOwn;
      other += toOther;
      if (toOwn < toOther) nearer++;
    });
    expect(centres.size).toBeGreaterThan(20);
    expect(own / run.ids.length).toBeLessThan(other / run.ids.length);
    expect(nearer / run.ids.length).toBeGreaterThanOrEqual(0.95);
  });

  it('sizes the clusters at the first placement so that no two of them overlap', () => {
    const { build, clustering } = medium();
    const run = startLayout(build, clustering.clusters);
    const list = [...discs(run.ids, run.positions(), clustering).values()];
    const overlaps: string[] = [];
    for (let a = 0; a < list.length; a++) {
      for (let b = a + 1; b < list.length; b++) {
        const one = list[a];
        const two = list[b];
        if (one === undefined || two === undefined) continue;
        if (distance(one.centre, two.centre) < one.radius + two.radius) overlaps.push(`${String(a)}-${String(b)}`);
      }
    }
    expect(overlaps).toEqual([]);
  });

  it(
    'moves the old subjects by a median of under 2 % of the width when 1 % new ones come in, starting each new one at its neighbours',
    () => {
      const { archive, build } = medium();
      const before = withoutPages(archive, 0.01, 1);
      const oldBuild = buildGraph(before);
      const oldClustering = clusterGraph(oldBuild, before);
      const oldXy = layoutGraph(oldBuild, oldClustering.clusters);
      const saved = positionsById(oldBuild.nodes.map((node) => node.id), oldXy);
      const clustering = clusterGraph(build, archive, oldClustering.clusters);

      const run = startLayout(build, clustering.clusters, saved);
      const fresh = run.ids.filter((id) => !saved.has(id));
      expect(fresh.length / run.ids.length).toBeGreaterThanOrEqual(0.005);
      expect(fresh.length / run.ids.length).toBeLessThanOrEqual(0.015);
      expect(run.refining).toBe(true);
      // Few iterations: the map is refined, not laid out again.
      expect(run.total).toBeLessThan(LAYOUT_PARAMS.iterations / 4);

      // Before any step, every new subject with an old neighbour is at their average, give or take
      // the small offset that keeps two from coinciding.
      const w = width(oldXy);
      const start = run.positions();
      const neighbours = new Map<string, string[]>();
      for (const edge of build.edges) {
        neighbours.set(edge.source, [...(neighbours.get(edge.source) ?? []), edge.target]);
        neighbours.set(edge.target, [...(neighbours.get(edge.target) ?? []), edge.source]);
      }
      let checked = 0;
      for (const id of fresh) {
        const old = [...new Set(neighbours.get(id) ?? [])].map((other) => saved.get(other)).filter((point) => point !== undefined);
        if (old.length === 0) continue;
        const average = { x: old.reduce((sum, p) => sum + p.x, 0) / old.length, y: old.reduce((sum, p) => sum + p.y, 0) / old.length };
        expect(distance(pointAt(start, run.ids.indexOf(id)), average)).toBeLessThan(0.02 * w);
        checked++;
      }
      expect(checked).toBeGreaterThan(fresh.length / 2);
      expect(median(movements(run.ids, start, saved))).toBe(0);

      while (!run.finished) run.step();
      const xy = run.positions();
      expect(allFinite(xy)).toBe(true);
      expect(median(movements(run.ids, xy, saved))).toBeLessThan(0.02 * w);
      // A refinement is as deterministic as a first layout.
      expect(layoutGraph(build, clustering.clusters, saved)).toEqual(xy);
    },
    SLOW,
  );

  it(
    'holds the old subjects near their saved positions even where the forces pull them away',
    () => {
      // Positions saved before ForceAtlas2 had settled them, as when the graph is closed mid-layout:
      // left free for the same iterations, the median subject moved about 4 % of the width.
      const { build, clustering } = medium();
      const placement = startLayout(build, clustering.clusters).positions();
      const saved = positionsById(build.nodes.map((node) => node.id), placement);
      const xy = layoutGraph(build, clustering.clusters, saved);
      expect(median(movements(build.nodes.map((node) => node.id), xy, saved))).toBeLessThan(0.015 * width(placement));
    },
    SLOW,
  );
});

// ---------------------------------------------------------------------------------------------
// Positions are never NaN

describe('no position is ever NaN', () => {
  it('for a build with no node', () => {
    const run = startLayout(handMade([]), []);
    expect(run.finished).toBe(true);
    expect(run.positions()).toEqual(new Float32Array());
    expect(layoutGraph(handMade([]), [], new Map([['a', { x: 1, y: 2 }]]))).toEqual(new Float32Array());
  });

  it('for one node, with or without a saved position', () => {
    const build = handMade(['a']);
    const xy = layoutGraph(build, oneCluster(['a']));
    expect(xy).toHaveLength(2);
    expect(allFinite(xy)).toBe(true);
    expect(layoutGraph(build, oneCluster(['a']), new Map([['a', { x: 3, y: -4 }]]))).toEqual(new Float32Array([3, -4]));
  });

  it('for nodes with no edges, each in a cluster of its own or all in one', () => {
    const ids = names('n', 40);
    const build = handMade(ids);
    for (const clusters of [oneCluster(ids), ids.map((id) => ({ id: `cluster:${id}`, members: [id] }))]) {
      const run = startLayout(build, clusters);
      expect(allFinite(run.positions())).toBe(true);
      while (!run.finished) {
        run.step();
        expect(allFinite(run.positions())).toBe(true);
      }
      expect(distinctPoints(run.positions())).toBe(ids.length);
    }
  });

  it('when every saved position is the same point, which says nothing and is laid out afresh', () => {
    const ids = names('n', 30);
    const build = handMade(ids, ids.slice(1).map((id, i) => [ids[i] ?? '', id]));
    const saved = new Map(ids.map((id) => [id, { x: 5, y: 5 }]));
    const run = startLayout(build, oneCluster(ids), saved);
    expect(run.refining).toBe(false);
    while (!run.finished) run.step();
    expect(allFinite(run.positions())).toBe(true);
    expect(distinctPoints(run.positions())).toBe(ids.length);
  });

  it('when some saved positions coincide and new nodes have them as their only neighbours', () => {
    // a1..a4 saved on one point, b1 and b2 elsewhere; c1..c6 new, each linked only to a1 or to both a2 and a3.
    const a = names('a', 4);
    const c = names('c', 6);
    const ids = [...a, 'b1', 'b2', ...c];
    const pairs: [string, string][] = [['a1', 'b1'], ['a4', 'b2'], ['c1', 'a1'], ['c2', 'a1'], ['c3', 'a1'], ['c4', 'a2'], ['c4', 'a3'], ['c5', 'a2'], ['c5', 'a3'], ['c6', 'c5']];
    const saved = new Map<string, Point>([...a.map((id): [string, Point] => [id, { x: 0, y: 0 }]), ['b1', { x: 40, y: 0 }], ['b2', { x: 0, y: 40 }]]);
    const run = startLayout(handMade(ids, pairs), oneCluster(ids), saved);
    expect(run.refining).toBe(true);
    expect(allFinite(run.positions())).toBe(true);
    expect(distinctPoints(run.positions())).toBe(ids.length);
    while (!run.finished) {
      run.step();
      expect(allFinite(run.positions())).toBe(true);
    }
    expect(distinctPoints(run.positions())).toBe(ids.length);
  });

  it('when a saved position is not finite, which counts as none', () => {
    const ids = names('n', 6);
    const build = handMade(ids, ids.slice(1).map((id, i) => [ids[i] ?? '', id]));
    const saved = new Map<string, Point>([
      ['n1', { x: 0, y: 0 }],
      ['n2', { x: Number.NaN, y: 1 }],
      ['n3', { x: Infinity, y: 0 }],
      ['n4', { x: 10, y: -Infinity }],
      ['n5', { x: 10, y: 10 }],
    ]);
    const run = startLayout(build, oneCluster(ids), saved);
    expect(run.refining).toBe(true);
    expect(allFinite(run.positions())).toBe(true);
    while (!run.finished) run.step();
    expect(allFinite(run.positions())).toBe(true);
    expect(distinctPoints(run.positions())).toBe(ids.length);
  });

  it('when saved positions are far out, or beyond what a layout can save, with new nodes linked to them and new nodes alone', () => {
    // f1 and f2 far out; g1 beyond 1e30, so it counts as new; h1 linked to f1; k1..k3 a new cluster of their own.
    const ids = ['f1', 'f2', 'g1', 'h1', 'k1', 'k2', 'k3'];
    const pairs: [string, string][] = [['f1', 'f2'], ['f2', 'g1'], ['h1', 'f1'], ['k1', 'k2'], ['k2', 'k3']];
    const saved = new Map<string, Point>([
      ['f1', { x: 1e29, y: 1e29 }],
      ['f2', { x: -1e29, y: -1e29 }],
      ['g1', { x: 1e300, y: 0 }],
    ]);
    const clusters = [
      { id: 'cluster:f1', members: ['f1', 'f2', 'g1', 'h1'] },
      { id: 'cluster:k1', members: ['k1', 'k2', 'k3'] },
    ];
    const run = startLayout(handMade(ids, pairs), clusters, saved);
    expect(run.refining).toBe(true);
    expect(allFinite(run.positions())).toBe(true);
    while (!run.finished) {
      run.step();
      expect(allFinite(run.positions())).toBe(true);
    }
  });

  it('for two nodes saved on one point, linked to each other', () => {
    const build = handMade(['a', 'b'], [['a', 'b']]);
    const saved = new Map([
      ['a', { x: 1, y: 1 }],
      ['b', { x: 1, y: 1 }],
    ]);
    // Two saved points that coincide say nothing either: a fresh layout.
    const xy = layoutGraph(build, oneCluster(['a', 'b']), saved);
    expect(allFinite(xy)).toBe(true);
    expect(distinctPoints(xy)).toBe(2);
  });
});
