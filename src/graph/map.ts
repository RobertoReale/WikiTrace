// The Map (BRIEF.md section 11, PLAN.md task 5.4): one bubble per cluster, sized by its subjects,
// placed so that strongly connected clusters sit near each other, with the groups of unconnected
// subjects set apart below. It answers "what have I been reading about?" at a glance.
//
// Placing the bubbles is a layout, so it runs in the graph worker (PLAN.md section 2, invariant
// 4), and it is deterministic: the same clusters give the same map (invariant 6). Each bubble is
// placed with its label as one rectangle, and no two rectangles overlap, so neither bubbles nor
// labels can collide however the map is scaled. The label's room is reckoned from its length
// here, where no text can be measured; the Map cuts a label short to that room once it has
// measured it. Pure and synchronous, no browser API.

import type { GraphBuild } from './build';
import type { Clustering } from './clusters';
import { MAP_PARAMS, type MapParams } from './params';

/** A cluster drawn as a bubble, its label centred below it. */
export interface MapBubble {
  /** The cluster's index in `Clustering.clusters`, which is its index in the page's `GraphView.clusters`. */
  cluster: number;
  /** The bubble's centre. */
  x: number;
  y: number;
  r: number;
  /** The width the label may take, centred on `x`: a longer label is cut short to it. */
  labelWidth: number;
}

/** The connection between two bubbles: the weights of every edge between their subjects, added up. */
export interface MapLink {
  /** Indices in `ClusterMap.bubbles`. */
  a: number;
  b: number;
  weight: number;
}

export interface ClusterMap {
  /** The largest clusters, at most `maxBubbles`, in the order of `Clustering.clusters`. */
  bubbles: MapBubble[];
  /** The strongest connections between the bubbles: each bubble's `linksPerBubble` heaviest, the heaviest first. */
  links: MapLink[];
  /** The indices of the clusters not drawn, the largest first: "and 25 smaller groups". */
  rest: number[];
  /** Everything lies within (0, 0) and (width, height). */
  width: number;
  height: number;
  /**
   * Where the groups set apart begin; their caption has the `apartGap` above it to itself.
   * Undefined when none is drawn.
   */
  apartTop: number | undefined;
  /** The baseline of their caption, "Not connected to the rest", in the middle of that gap. */
  apartCaption: number | undefined;
  /** How the labels are set: a line of name, then a line of count, below the bubble. */
  text: { size: number; line: number; gap: number };
}

/** A bubble's room: its rectangle around the centre, label included. */
interface Unit {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface Placed {
  x: number;
  y: number;
  unit: Unit;
}

/** The caption above the groups set apart. */
export const APART_CAPTION = 'Not connected to the rest';

/** "1 subject", "1,234 subjects": the label's second line, also in the Map's interface. */
export function subjectCount(n: number): string {
  return `${n.toLocaleString('en')} ${n === 1 ? 'subject' : 'subjects'}`;
}

function overlaps(x: number, y: number, unit: Unit, placed: readonly Placed[], gap: number): boolean {
  for (const other of placed) {
    if (
      x + unit.right + gap > other.x + other.unit.left &&
      other.x + other.unit.right + gap > x + unit.left &&
      y + unit.bottom + gap > other.y + other.unit.top &&
      other.y + other.unit.bottom + gap > y + unit.top
    ) {
      return true;
    }
  }
  return false;
}

/**
 * The free place nearest to `(ax, ay)`: the anchor itself when it is free, else one of the places
 * touching a side of a bubble already placed, centred on it or aligned with one of its edges. A
 * search over every place near the anchor took 400 ms on `large`; these are at most twelve per
 * bubble placed, and one of them is always free: the right side of the rightmost bubble.
 */
function freePlace(ax: number, ay: number, unit: Unit, placed: readonly Placed[], gap: number): { x: number; y: number } {
  if (!overlaps(ax, ay, unit, placed, gap)) return { x: ax, y: ay };
  let best: { x: number; y: number } | undefined;
  let bestDistance = Infinity;
  const consider = (x: number, y: number): void => {
    const distance = (x - ax) ** 2 + (y - ay) ** 2;
    if (distance < bestDistance && !overlaps(x, y, unit, placed, gap)) {
      best = { x, y };
      bestDistance = distance;
    }
  };
  for (const other of placed) {
    const rows = [other.y, other.y + other.unit.top - unit.top, other.y + other.unit.bottom - unit.bottom];
    const columns = [other.x, other.x + other.unit.left - unit.left, other.x + other.unit.right - unit.right];
    const right = other.x + other.unit.right + gap - unit.left;
    const left = other.x + other.unit.left - gap - unit.right;
    const below = other.y + other.unit.bottom + gap - unit.top;
    const above = other.y + other.unit.top - gap - unit.bottom;
    for (const y of rows) {
      consider(right, y);
      consider(left, y);
    }
    for (const x of columns) {
      consider(x, below);
      consider(x, above);
    }
  }
  if (best) return best;
  // Only rounding could get here: then clear of everything, to the right.
  const rightmost = Math.max(...placed.map((other) => other.x + other.unit.right));
  return { x: rightmost + 2 * gap - unit.left, y: ay };
}

/** The map of `clustering`'s clusters, connected by `build`'s edges. */
export function mapClusters(build: Pick<GraphBuild, 'edges'>, clustering: Pick<Clustering, 'clusters'>, params: MapParams = MAP_PARAMS): ClusterMap {
  const clusters = clustering.clusters;
  const drawn = clusters.slice(0, params.maxBubbles);
  const rest = clusters.slice(drawn.length).map((_, at) => drawn.length + at);
  const text = { size: params.fontSize, line: params.lineHeight, gap: params.labelGap };
  if (drawn.length === 0) return { bubbles: [], links: [], rest, width: 2 * params.margin, height: 2 * params.margin, apartTop: undefined, apartCaption: undefined, text };

  // What connects each pair of bubbles: the edges between their subjects, by weight.
  const bubbleOf = new Map<string, number>();
  drawn.forEach((cluster, at) => {
    for (const member of cluster.members) bubbleOf.set(member, at);
  });
  const between = new Map<number, number>();
  const n = drawn.length;
  for (const edge of build.edges) {
    const a = bubbleOf.get(edge.source);
    const b = bubbleOf.get(edge.target);
    if (a === undefined || b === undefined || a === b) continue;
    const key = a < b ? a * n + b : b * n + a;
    between.set(key, (between.get(key) ?? 0) + edge.weight);
  }
  const neighbours: { other: number; weight: number }[][] = drawn.map(() => []);
  for (const [key, weight] of between) {
    const a = Math.floor(key / n);
    const b = key % n;
    neighbours[a]?.push({ other: b, weight });
    neighbours[b]?.push({ other: a, weight });
  }
  for (const list of neighbours) list.sort((x, y) => y.weight - x.weight || x.other - y.other);

  // Each bubble's room: area in proportion to subjects, its label below.
  const largest = Math.max(...drawn.map((cluster) => cluster.members.length), 1);
  const radii = drawn.map((cluster) => Math.max(params.minRadius, params.maxRadius * Math.sqrt(cluster.members.length / largest)));
  const labelWidths = drawn.map((cluster) => {
    const characters = Math.max(cluster.name.length, subjectCount(cluster.members.length).length);
    return Math.min(params.maxLabelWidth, Math.ceil(characters * params.charWidth * params.fontSize));
  });
  const units = drawn.map((_, at): Unit => {
    const r = radii[at] ?? params.minRadius;
    const half = Math.max(r, (labelWidths[at] ?? 0) / 2);
    return { left: -half, right: half, top: -r, bottom: r + params.labelGap + 2 * params.lineHeight };
  });

  // The connected clusters, the largest first, each as near as it can be to the bubbles it is
  // most connected to.
  const places: (Placed | undefined)[] = drawn.map(() => undefined);
  const placed: Placed[] = [];
  drawn.forEach((cluster, at) => {
    if (cluster.unconnected) return;
    let ax = 0;
    let ay = 0;
    let total = 0;
    for (const { other, weight } of neighbours[at] ?? []) {
      const there = places[other];
      if (!there) continue;
      ax += there.x * weight;
      ay += there.y * weight;
      total += weight;
    }
    if (total > 0) {
      ax /= total;
      ay /= total;
    }
    const unit = units[at] ?? { left: 0, right: 0, top: 0, bottom: 0 };
    const { x, y } = freePlace(ax, ay, unit, placed, params.gap);
    const place = { x, y, unit };
    places[at] = place;
    placed.push(place);
  });

  // The groups of unconnected subjects, in rows below, apart from the rest.
  let minX = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const place of placed) {
    minX = Math.min(minX, place.x + place.unit.left);
    maxX = Math.max(maxX, place.x + place.unit.right);
    maxY = Math.max(maxY, place.y + place.unit.bottom);
  }
  let apartTop: number | undefined;
  const apart = drawn.map((_, at) => at).filter((at) => drawn[at]?.unconnected === true);
  if (apart.length > 0) {
    if (placed.length === 0) {
      minX = 0;
      maxX = 0;
      apartTop = 0;
    } else {
      apartTop = maxY + params.apartGap;
    }
    const rowWidth = Math.max(maxX - minX, params.apartMinWidth);
    let cursor = minX;
    let rowTop = apartTop;
    let rowBottom = apartTop;
    for (const at of apart) {
      const unit = units[at] ?? { left: 0, right: 0, top: 0, bottom: 0 };
      const width = unit.right - unit.left;
      if (cursor > minX && cursor + width > minX + rowWidth) {
        cursor = minX;
        rowTop = rowBottom + params.gap;
      }
      const place = { x: cursor - unit.left, y: rowTop - unit.top, unit };
      places[at] = place;
      placed.push(place);
      cursor += width + params.gap;
      rowBottom = Math.max(rowBottom, place.y + unit.bottom);
    }
  }

  // Everything moved to start at the margin.
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const place of placed) {
    left = Math.min(left, place.x + place.unit.left);
    top = Math.min(top, place.y + place.unit.top);
    right = Math.max(right, place.x + place.unit.right);
    bottom = Math.max(bottom, place.y + place.unit.bottom);
  }
  const dx = params.margin - left;
  // The caption of the groups set apart sits in the gap above them, which is kept even when no
  // connected cluster is drawn above it.
  const dy = params.margin - (apartTop === undefined ? top : Math.min(top, apartTop - params.apartGap));
  const bubbles = drawn.map((_, at): MapBubble => {
    const place = places[at] ?? { x: 0, y: 0, unit: units[at] };
    return { cluster: at, x: place.x + dx, y: place.y + dy, r: radii[at] ?? params.minRadius, labelWidth: Math.max(labelWidths[at] ?? 0, 2 * (radii[at] ?? 0)) };
  });

  // Each bubble's strongest connections, once each.
  const kept = new Map<number, MapLink>();
  neighbours.forEach((list, a) => {
    for (const { other, weight } of list.slice(0, params.linksPerBubble)) {
      const [x, y] = a < other ? [a, other] : [other, a];
      kept.set(x * n + y, { a: x, b: y, weight });
    }
  });
  const links = [...kept.values()].sort((x, y) => y.weight - x.weight || x.a - y.a || x.b - y.b);

  return {
    bubbles,
    links,
    rest,
    // Wide enough for the caption, which starts at the left margin.
    width: Math.max(right - left, apartTop === undefined ? 0 : Math.ceil(APART_CAPTION.length * params.charWidth * params.fontSize)) + 2 * params.margin,
    height: bottom + dy + params.margin,
    apartTop: apartTop === undefined ? undefined : apartTop + dy,
    apartCaption: apartTop === undefined ? undefined : apartTop + dy - (params.apartGap - params.fontSize) / 2,
    text,
  };
}
