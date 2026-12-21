// Layout (BRIEF.md section 12, PLAN.md task 4.3): a position for every subject of a build, worked
// out in steps that the graph worker can stop between and report after.
//
// A layout from random positions is unreadable until near its end, and a full one of 10,000
// subjects takes about 21 s (BRIEF.md section 3). So the first placement already shows the map:
// the clusters are laid out as one small graph of discs, each sized by its members and spread so
// that none overlaps, and each cluster's subjects fill its disc, the most connected at the centre.
// ForceAtlas2 with Barnes-Hut then refines that picture.
//
// With positions saved from an earlier layout, the map must not reshuffle under the owner: an old
// subject starts where it was, a new one at the average of its neighbours, a few iterations make
// room for the new ones, and after each step every old subject is pulled back towards its place.
//
// The library's own worker is built from a Blob, which the extension avoids (BRIEF.md section
// 12): its synchronous function runs here, inside the graph worker, one step at a time. Pure and
// deterministic: no clock and no Math.random, so the same build and clusters give the same
// positions (PLAN.md section 2, invariant 6).

import { UndirectedGraph } from 'graphology';
import forceAtlas2, { type ForceAtlas2Settings } from 'graphology-layout-forceatlas2';
import type { GraphBuild } from './build';
import type { Cluster } from './clusters';
import { LAYOUT_PARAMS, type LayoutParams } from './params';

// ---------------------------------------------------------------------------------------------
// What goes in and what comes out

export interface Point {
  x: number;
  y: number;
}

/** Positions saved from an earlier layout, by node id. A position that is not finite, or beyond 1e30, counts as none. */
export type SavedPositions = ReadonlyMap<string, Readonly<Point>>;

/** What the layout reads of the clustering: who is in which cluster, the largest first. */
export type LayoutClusters = readonly Pick<Cluster, 'id' | 'members'>[];

export interface LayoutRun {
  /** The build's node ids, in its order: node `i` is at `(xy[2i], xy[2i + 1])` of `positions()`. */
  readonly ids: readonly string[];
  /** Whether it started from saved positions, and so holds the old subjects near them. */
  readonly refining: boolean;
  /** The ForceAtlas2 iterations it makes in all. */
  readonly total: number;
  /** The iterations made so far: `completed / total` is the progress to show. */
  readonly completed: number;
  /** Whether every iteration is made. */
  readonly finished: boolean;
  /** Makes the next `stepIterations` iterations, or what is left of them; nothing once finished. */
  step(): void;
  /** The positions now, x then y of each node in the order of `ids`: a new array, so transferable. */
  positions(): Float32Array;
}

/**
 * Starts a layout of `build`, whose nodes `clusters` group: the first placement is made at once, and
 * `positions()` returns it before any step. With `saved` positions for some of its nodes, it
 * refines them instead of starting again.
 */
export function startLayout(build: GraphBuild, clusters: LayoutClusters, saved?: SavedPositions, params: LayoutParams = LAYOUT_PARAMS): LayoutRun {
  return new Run(build, clusters, saved, params);
}

/** A whole layout, every step at once: for tests and for callers that need not report progress. */
export function layoutGraph(build: GraphBuild, clusters: LayoutClusters, saved?: SavedPositions, params: LayoutParams = LAYOUT_PARAMS): Float32Array {
  const run = startLayout(build, clusters, saved, params);
  while (!run.finished) run.step();
  return run.positions();
}

/** The positions of a run by node id, as a later layout takes them back. */
export function positionsById(ids: readonly string[], xy: ArrayLike<number>): Map<string, Point> {
  const result = new Map<string, Point>();
  ids.forEach((id, i) => result.set(id, { x: xy[2 * i] ?? 0, y: xy[2 * i + 1] ?? 0 }));
  return result;
}

// ---------------------------------------------------------------------------------------------
// Helpers

interface NodeAttributes {
  x: number;
  y: number;
  size?: number;
}

interface EdgeAttributes {
  weight: number;
}

type LayoutGraph = UndirectedGraph<NodeAttributes, EdgeAttributes>;

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** How many ever larger offsets a point that falls on another gets before it is left there. */
const SEPARATION_ATTEMPTS = 64;

/**
 * The largest saved coordinate taken. Positions go out as 32-bit floats, so no layout saves one
 * beyond about 3.4e38; well below that, every sum and product of the layout stays finite.
 */
const MAX_COORDINATE = 1e30;

/** Whether a saved coordinate can be used: finite, and no larger than any layout gives. */
function usable(value: number): boolean {
  return Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE;
}

/** Two numbers in [0, 1) from a text (FNV-1a, then a murmur3 finaliser): the same text, the same numbers, on every engine. */
function hashUnits(text: string): [number, number] {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  let g = h ^ (h >>> 16);
  g = Math.imul(g, 0x85ebca6b);
  g ^= g >>> 13;
  g = Math.imul(g, 0xc2b2ae35);
  g ^= g >>> 16;
  return [(h >>> 0) / 4_294_967_296, (g >>> 0) / 4_294_967_296];
}

/** An offset of length between half `radius` and `radius`, in a direction fixed by `text`. */
function offsetOf(text: string, radius: number): Point {
  const [angle, length] = hashUnits(text);
  const r = radius * (0.5 + 0.5 * length);
  return { x: r * Math.cos(2 * Math.PI * angle), y: r * Math.sin(2 * Math.PI * angle) };
}

/**
 * Moves each of `nodes`, in that order, a little away from any point taken before it: those in
 * `taken` and the earlier ones. ForceAtlas2 pushes nothing apart at distance zero, so two subjects
 * on one point would stay there for good. Returns the points now taken. Gives up after a bounded
 * number of tries, which only a point too large for the offset to change it can need.
 */
function separateCoincident(xy: Float64Array, keys: readonly string[], radius: number, nodes: Iterable<number>, taken = new Set<string>()): Set<string> {
  const step = radius > 0 && Number.isFinite(radius) ? radius : 1;
  for (const i of nodes) {
    let key = `${String(xy[2 * i])},${String(xy[2 * i + 1])}`;
    for (let attempt = 1; taken.has(key) && attempt <= SEPARATION_ATTEMPTS; attempt++) {
      const offset = offsetOf(`${keys[i] ?? ''}\u0000${String(attempt)}`, step * attempt);
      xy[2 * i] = (xy[2 * i] ?? 0) + offset.x;
      xy[2 * i + 1] = (xy[2 * i + 1] ?? 0) + offset.y;
      key = `${String(xy[2 * i])},${String(xy[2 * i + 1])}`;
    }
    taken.add(key);
  }
  return taken;
}

/** 0, 1, ... `count` - 1. */
function range(count: number): number[] {
  return Array.from({ length: count }, (_, i) => i);
}

/** A graph for ForceAtlas2: one node per key, and the weights of the pairs, summed when a pair comes twice. */
function weightedGraph(keys: readonly string[], pairs: Iterable<readonly [number, number, number]>): LayoutGraph {
  const graph: LayoutGraph = new UndirectedGraph<NodeAttributes, EdgeAttributes>();
  for (const key of keys) graph.addNode(key, { x: 0, y: 0 });
  for (const [a, b, weight] of pairs) {
    const source = keys[a];
    const target = keys[b];
    if (source === undefined || target === undefined || a === b || !(weight > 0)) continue;
    const edge = graph.edge(source, target);
    if (edge === undefined) graph.addEdge(source, target, { weight });
    else graph.setEdgeAttribute(edge, 'weight', graph.getEdgeAttribute(edge, 'weight') + weight);
  }
  return graph;
}

function writePositions(graph: LayoutGraph, xy: Float64Array): void {
  let i = 0;
  graph.updateEachNodeAttributes((_node, attributes) => {
    attributes.x = xy[2 * i] ?? 0;
    attributes.y = xy[2 * i + 1] ?? 0;
    i++;
    return attributes;
  });
}

/** Reads the positions back, keeping the last one of any node that ended up anywhere but on a finite point. */
function readPositions(graph: LayoutGraph, xy: Float64Array): void {
  let i = 0;
  graph.forEachNode((_node, attributes) => {
    if (Number.isFinite(attributes.x) && Number.isFinite(attributes.y)) {
      xy[2 * i] = attributes.x;
      xy[2 * i + 1] = attributes.y;
    }
    i++;
  });
}

/** Runs ForceAtlas2 with the library's synchronous function. One node or none has nowhere to go. */
function settle(graph: LayoutGraph, xy: Float64Array, iterations: number, settings: ForceAtlas2Settings): void {
  if (iterations <= 0 || graph.order < 2) return;
  writePositions(graph, xy);
  forceAtlas2.assign(graph, { iterations, settings, getEdgeWeight: 'weight' });
  readPositions(graph, xy);
}

/** The radius of a disc that gives each of `count` subjects a square of side `spacing`. */
function discRadius(count: number, spacing: number): number {
  return spacing * Math.sqrt(count / Math.PI);
}

/**
 * Fills a disc with `members`, the first at its centre and each next one further out, a golden
 * angle round from the last: an even spread with no two on one point.
 */
function fillDisc(xy: Float64Array, members: readonly number[], centre: Point, radius: number): void {
  const count = members.length;
  members.forEach((node, k) => {
    const r = radius * Math.sqrt(k / count);
    xy[2 * node] = centre.x + r * Math.cos(k * GOLDEN_ANGLE);
    xy[2 * node + 1] = centre.y + r * Math.sin(k * GOLDEN_ANGLE);
  });
}

/** How far apart subjects are in a set of points: the side of the square each would have in their bounding box. */
function typicalSpacing(xy: Float64Array, nodes: readonly number[], fallback: number): number {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const i of nodes) {
    const x = xy[2 * i] ?? 0;
    const y = xy[2 * i + 1] ?? 0;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const width = maxX - minX;
  const height = maxY - minY;
  // A product that overflows, from saved points far beyond any layout's, falls back too.
  const spacing = width > 0 && height > 0 ? Math.sqrt(width / nodes.length) * Math.sqrt(height) : Math.max(width, height) / nodes.length;
  return spacing > 0 && Number.isFinite(spacing) ? spacing : fallback;
}

// ---------------------------------------------------------------------------------------------
// The run

class Run implements LayoutRun {
  readonly ids: readonly string[];
  readonly refining: boolean;
  readonly total: number;

  private done = 0;
  private readonly params: LayoutParams;
  private readonly xy: Float64Array;
  /** The build's edges, by node index, until `graph` is made from them. */
  private pairs: [number, number, number][];
  /** ForceAtlas2's graph (`forceGraph`). */
  private graph: LayoutGraph | undefined;
  private readonly settings: ForceAtlas2Settings;
  /** Where each old subject is held, x then y; NaN for a new one. Only when refining. */
  private readonly anchors: Float64Array | undefined;

  constructor(build: GraphBuild, clusters: LayoutClusters, saved: SavedPositions | undefined, params: LayoutParams) {
    this.params = params;
    const ids = build.nodes.map((node) => node.id);
    this.ids = ids;
    const index = new Map<string, number>(ids.map((id, i) => [id, i]));
    const pairs: [number, number, number][] = [];
    for (const edge of build.edges) {
      const a = index.get(edge.source);
      const b = index.get(edge.target);
      if (a !== undefined && b !== undefined) pairs.push([a, b, edge.weight]);
    }
    this.pairs = pairs;
    this.xy = new Float64Array(2 * ids.length);
    this.settings = {
      // LinLog keeps clusters apart: with the default model, on `medium`, a third of the subjects
      // ended nearer another cluster's centre than their own; with LinLog, 6 %.
      linLogMode: true,
      barnesHutOptimize: true,
      barnesHutTheta: params.barnesHutTheta,
      strongGravityMode: true,
      gravity: params.gravity,
      scalingRatio: params.scalingRatio,
      // The library's own rule (`inferSettings`): the larger the graph, the slower each move.
      slowDown: 1 + Math.log(Math.max(1, ids.length)),
    };

    const groups = groupsOf(ids, index, clusters);
    const old = savedIndices(ids, saved);
    if (old === undefined) {
      this.refining = false;
      this.anchors = undefined;
      this.total = ids.length > 1 ? params.iterations : 0;
      placeFirst(this.xy, ids, groups, pairs, params);
    } else {
      this.refining = true;
      const newShare = (ids.length - old.length) / ids.length;
      // A few iterations when little is new, more as more is: a large import needs room made.
      this.total = ids.length > 1 ? Math.round(params.refineIterations + (params.iterations - params.refineIterations) * newShare) : 0;
      this.anchors = placeFromSaved(this.xy, ids, groups, this.forceGraph(), index, old, saved ?? new Map(), params);
    }
  }

  /**
   * ForceAtlas2's graph, made when it is first needed: some 0.3 s on `large`, which the first
   * placement does not need, and the owner is waiting for that one (BRIEF.md section 12's 5 s).
   */
  private forceGraph(): LayoutGraph {
    if (!this.graph) {
      this.graph = weightedGraph(this.ids, this.pairs);
      this.pairs = [];
    }
    return this.graph;
  }

  get completed(): number {
    return this.done;
  }

  get finished(): boolean {
    return this.done >= this.total;
  }

  step(): void {
    if (this.finished) return;
    const iterations = Math.min(Math.max(1, Math.floor(this.params.stepIterations)), this.total - this.done);
    settle(this.forceGraph(), this.xy, iterations, this.settings);
    const anchors = this.anchors;
    if (anchors !== undefined) {
      const keep = 1 - this.params.hold;
      for (let k = 0; k < anchors.length; k++) {
        const anchor = anchors[k] ?? Number.NaN;
        if (Number.isNaN(anchor)) continue;
        const held = anchor + ((this.xy[k] ?? anchor) - anchor) * keep;
        this.xy[k] = Number.isFinite(held) ? held : anchor;
      }
    }
    this.done += iterations;
  }

  positions(): Float32Array {
    return Float32Array.from(this.xy);
  }
}

/** The nodes of each cluster, by index, in the clusters' order and their members' order; any node in none goes in one group at the end. */
function groupsOf(ids: readonly string[], index: ReadonlyMap<string, number>, clusters: LayoutClusters): number[][] {
  const grouped = new Uint8Array(ids.length);
  const groups: number[][] = [];
  for (const cluster of clusters) {
    const members: number[] = [];
    for (const id of cluster.members) {
      const i = index.get(id);
      if (i === undefined || grouped[i] === 1) continue;
      grouped[i] = 1;
      members.push(i);
    }
    if (members.length > 0) groups.push(members);
  }
  const rest = ids.map((_id, i) => i).filter((i) => grouped[i] === 0);
  if (rest.length > 0) groups.push(rest);
  return groups;
}

/**
 * The nodes that have a finite saved position, or `undefined` when the saved positions say nothing:
 * none of the build's nodes has one, or two or more have and all are on one point.
 */
function savedIndices(ids: readonly string[], saved: SavedPositions | undefined): number[] | undefined {
  if (saved === undefined || saved.size === 0) return undefined;
  const old: number[] = [];
  let first: Readonly<Point> | undefined;
  let spread = false;
  for (let i = 0; i < ids.length; i++) {
    const point = saved.get(ids[i] ?? '');
    if (point === undefined || !usable(point.x) || !usable(point.y)) continue;
    old.push(i);
    if (first === undefined) first = point;
    else if (point.x !== first.x || point.y !== first.y) spread = true;
  }
  if (old.length === 0 || (old.length > 1 && !spread)) return undefined;
  return old;
}

// ---------------------------------------------------------------------------------------------
// The first placement: the clusters, then their subjects

/**
 * Places the clusters by a small ForceAtlas2 layout of the cluster graph, each a disc whose area
 * holds its members, then scales the whole so that the two closest discs are `clusterGap` apart
 * and no two overlap; then fills each disc with its members.
 */
function placeFirst(xy: Float64Array, ids: readonly string[], groups: readonly number[][], pairs: readonly (readonly [number, number, number])[], params: LayoutParams): void {
  const count = groups.length;
  const groupOf = new Int32Array(ids.length);
  groups.forEach((members, g) => {
    for (const i of members) groupOf[i] = g;
  });
  const radii = groups.map((members) => discRadius(members.length, params.nodeSpacing));
  const centres = new Float64Array(2 * count);

  // A spiral, the largest cluster at the centre, as ForceAtlas2's start: every disc gets about the room it needs.
  let room = 0;
  radii.forEach((radius, g) => {
    const r = Math.sqrt(room);
    centres[2 * g] = r * Math.cos(g * GOLDEN_ANGLE);
    centres[2 * g + 1] = r * Math.sin(g * GOLDEN_ANGLE);
    room += (2 * radius + params.clusterGap) ** 2;
  });

  const keys = groups.map((_members, g) => String(g));
  const between: [number, number, number][] = [];
  for (const [a, b, weight] of pairs) {
    const ga = groupOf[a] ?? 0;
    const gb = groupOf[b] ?? 0;
    if (ga !== gb) between.push([ga, gb, weight]);
  }
  const graph = weightedGraph(keys, between);
  graph.updateEachNodeAttributes((node, attributes) => ({ ...attributes, size: radii[Number(node)] ?? 0 }));
  settle(graph, centres, params.clusterIterations, {
    adjustSizes: true,
    barnesHutOptimize: count > params.clusterBarnesHutAbove,
    barnesHutTheta: params.barnesHutTheta,
    strongGravityMode: true,
    gravity: params.gravity,
    scalingRatio: params.scalingRatio,
    slowDown: 1 + Math.log(Math.max(1, count)),
  });
  separateCoincident(centres, keys, params.nodeSpacing, range(count));

  // Centred on the subjects' mean, where ForceAtlas2's gravity pulls, and scaled so that the
  // closest pair of discs is just `clusterGap` apart: no overlap, and no more room than that needs.
  let cx = 0;
  let cy = 0;
  groups.forEach((members, g) => {
    cx += (centres[2 * g] ?? 0) * members.length;
    cy += (centres[2 * g + 1] ?? 0) * members.length;
  });
  cx /= Math.max(1, ids.length);
  cy /= Math.max(1, ids.length);
  let scale = 0;
  for (let g = 0; g < count; g++) {
    for (let h = g + 1; h < count; h++) {
      const distance = Math.hypot((centres[2 * g] ?? 0) - (centres[2 * h] ?? 0), (centres[2 * g + 1] ?? 0) - (centres[2 * h + 1] ?? 0));
      scale = Math.max(scale, ((radii[g] ?? 0) + (radii[h] ?? 0) + params.clusterGap) / distance);
    }
  }
  if (!Number.isFinite(scale)) scale = 1;
  groups.forEach((members, g) => {
    const centre = { x: ((centres[2 * g] ?? 0) - cx) * scale, y: ((centres[2 * g + 1] ?? 0) - cy) * scale };
    fillDisc(xy, members, centre, radii[g] ?? 0);
  });
  separateCoincident(xy, ids, params.nodeSpacing, range(ids.length));
}

// ---------------------------------------------------------------------------------------------
// From saved positions

/**
 * Puts each old node where it was saved and each new one near what it is connected to: at the
 * average of its placed neighbours, in rounds outwards from the old nodes; then, for those with
 * no way to an old node, near the old members of their cluster; then, for a cluster with none,
 * in a disc of its own just outside the map. Returns where the old nodes are held.
 */
function placeFromSaved(
  xy: Float64Array,
  ids: readonly string[],
  groups: readonly number[][],
  graph: LayoutGraph,
  index: ReadonlyMap<string, number>,
  old: readonly number[],
  saved: SavedPositions,
  params: LayoutParams,
): Float64Array {
  // 0 for a node not placed yet, 1 for an old one, and from 2 on the round that placed a new one.
  const placed = new Int32Array(ids.length);
  for (const i of old) {
    const point = saved.get(ids[i] ?? '');
    xy[2 * i] = point?.x ?? 0;
    xy[2 * i + 1] = point?.y ?? 0;
    placed[i] = 1;
  }
  const spacing = typicalSpacing(xy, old, params.nodeSpacing);
  const taken = separateCoincident(xy, ids, spacing * params.jitter, old);
  const anchors = new Float64Array(2 * ids.length).fill(Number.NaN);
  for (const i of old) {
    anchors[2 * i] = xy[2 * i] ?? 0;
    anchors[2 * i + 1] = xy[2 * i + 1] ?? 0;
  }

  // Rounds: a node takes the average of the neighbours placed in earlier rounds only, so that the
  // order nodes are visited in within a round changes nothing.
  for (let round = 2; ; round++) {
    let moved = false;
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i] ?? '';
      if (placed[i] !== 0) continue;
      let sx = 0;
      let sy = 0;
      let n = 0;
      for (const neighbour of graph.neighbors(id)) {
        const j = index.get(neighbour) ?? -1;
        const p = placed[j] ?? 0;
        if (p === 0 || p === round) continue;
        sx += xy[2 * j] ?? 0;
        sy += xy[2 * j + 1] ?? 0;
        n++;
      }
      if (n === 0) continue;
      const offset = offsetOf(id, spacing * params.jitter);
      xy[2 * i] = sx / n + offset.x;
      xy[2 * i + 1] = sy / n + offset.y;
      placed[i] = round;
      moved = true;
    }
    if (!moved) break;
  }

  // What is left has no path to an old node: near its cluster's placed members, or in a new disc.
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  ids.forEach((_id, i) => {
    if (placed[i] === 0) return;
    minX = Math.min(minX, xy[2 * i] ?? 0);
    maxX = Math.max(maxX, xy[2 * i] ?? 0);
    minY = Math.min(minY, xy[2 * i + 1] ?? 0);
    maxY = Math.max(maxY, xy[2 * i + 1] ?? 0);
  });
  // Halved before they are added, and checked, so that saved points far beyond any layout's cannot overflow.
  const middle = { x: minX / 2 + maxX / 2, y: minY / 2 + maxY / 2 };
  const span = Math.hypot(maxX / 2 - minX / 2, maxY / 2 - minY / 2) + spacing;
  const reach = Number.isFinite(span) ? span : spacing;
  let outside = 0;
  for (const members of groups) {
    const left = members.filter((i) => placed[i] === 0);
    if (left.length === 0) continue;
    const there = members.filter((i) => placed[i] !== 0);
    if (there.length > 0) {
      const centre = { x: 0, y: 0 };
      for (const i of there) {
        centre.x += (xy[2 * i] ?? 0) / there.length;
        centre.y += (xy[2 * i + 1] ?? 0) / there.length;
      }
      for (const i of left) {
        const offset = offsetOf(ids[i] ?? '', spacing);
        xy[2 * i] = centre.x + offset.x;
        xy[2 * i + 1] = centre.y + offset.y;
      }
    } else {
      const radius = discRadius(left.length, spacing);
      const angle = outside * GOLDEN_ANGLE;
      const centre = { x: middle.x + (reach + radius) * Math.cos(angle), y: middle.y + (reach + radius) * Math.sin(angle) };
      fillDisc(xy, left, centre, radius);
      outside++;
    }
    for (const i of left) placed[i] = 1;
  }
  separateCoincident(xy, ids, spacing * params.jitter, range(ids.length).filter((i) => Number.isNaN(anchors[2 * i])), taken);
  return anchors;
}
