// The Map's layout (PLAN.md task 5.4, src/graph/map.ts), without a page: at most 60 bubbles and
// the rest counted, bubbles and labels that never overlap, the unconnected groups set apart below,
// a small cluster placed next to the one it is most connected to, each bubble's strongest
// connections, and the same map for the same clusters.

import { describe, expect, it } from 'vitest';
import type { GraphEdge } from '../../src/graph/build';
import type { Cluster } from '../../src/graph/clusters';
import { mapClusters, subjectCount, type ClusterMap } from '../../src/graph/map';
import { MAP_PARAMS } from '../../src/graph/params';

interface Spec {
  size: number;
  name?: string;
  unconnected?: boolean;
}

function clustersOf(specs: readonly Spec[]): { clusters: Cluster[]; clusterOf: Map<string, string> } {
  const clusters = specs.map((spec, at): Cluster => {
    const name = spec.name ?? `Cluster ${String(at)}`;
    return {
      id: `cluster:c${String(at)}`,
      members: Array.from({ length: spec.size }, (_, j) => `c${String(at)}-${String(j)}`),
      name,
      named: false,
      autoName: name,
      topic: 'science',
      colour: 'science',
      unconnected: spec.unconnected === true,
    };
  });
  const clusterOf = new Map<string, string>();
  for (const cluster of clusters) for (const member of cluster.members) clusterOf.set(member, cluster.id);
  return { clusters, clusterOf };
}

/** An edge between the first subjects of clusters `a` and `b`. */
function edge(a: number, b: number, weight: number): GraphEdge {
  return { source: `c${String(a)}-0`, target: `c${String(b)}-0`, type: 'link', weight, reason: { both: false } };
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Each bubble's square and its label's box, as the Map draws them. */
function boxesOf(map: ClusterMap): { bubble: Box; label: Box }[] {
  return map.bubbles.map(({ x, y, r, labelWidth }) => ({
    bubble: { left: x - r, right: x + r, top: y - r, bottom: y + r },
    label: { left: x - labelWidth / 2, right: x + labelWidth / 2, top: y + r + map.text.gap, bottom: y + r + map.text.gap + 2 * map.text.line },
  }));
}

const meet = (a: Box, b: Box): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Sizes falling from 400 to 5, some names long, every fifth group unconnected, edges between neighbours. */
function many(count: number): { specs: Spec[]; edges: GraphEdge[] } {
  const specs = Array.from({ length: count }, (_, at): Spec => ({
    size: Math.max(5, Math.round(400 / (1 + at / 3))),
    name: at % 3 === 0 ? `Storia d'Italia, Repubblica romana, Impero bizantino ${String(at)}` : `Fisica ${String(at)}`,
    unconnected: at % 5 === 4,
  }));
  const edges: GraphEdge[] = [];
  for (let a = 0; a < count; a++) {
    if (specs[a]?.unconnected === true) continue;
    for (const b of [a + 1, a + 7, a * 2 + 3]) if (b < count && specs[b]?.unconnected !== true) edges.push(edge(a, b, 1 + ((a * 7 + b) % 5)));
  }
  return { specs, edges };
}

describe('mapClusters', () => {
  it('draws nothing for no cluster', () => {
    const map = mapClusters({ edges: [] }, clustersOf([]));
    expect(map.bubbles).toEqual([]);
    expect(map.rest).toEqual([]);
    expect(map.apartTop).toBeUndefined();
  });

  it('draws the 60 largest clusters and counts the rest, so that every subject is counted once', () => {
    const { specs, edges } = many(85);
    const clustering = clustersOf(specs);
    const map = mapClusters({ edges }, clustering);
    expect(map.bubbles.map((bubble) => bubble.cluster)).toEqual(Array.from({ length: MAP_PARAMS.maxBubbles }, (_, at) => at));
    expect(map.rest).toEqual(Array.from({ length: 25 }, (_, at) => 60 + at));
    const counted = [...map.bubbles.map((bubble) => bubble.cluster), ...map.rest].reduce((sum, at) => sum + (clustering.clusters[at]?.members.length ?? 0), 0);
    expect(counted).toBe(specs.reduce((sum, spec) => sum + spec.size, 0));
  });

  it('sizes bubbles by subjects: area in proportion, never below the least radius', () => {
    const map = mapClusters({ edges: [] }, clustersOf([{ size: 400 }, { size: 100 }, { size: 1 }]));
    const [big, quarter, tiny] = map.bubbles;
    expect(big?.r).toBe(MAP_PARAMS.maxRadius);
    expect(quarter?.r).toBeCloseTo(MAP_PARAMS.maxRadius / 2);
    expect(tiny?.r).toBe(MAP_PARAMS.minRadius);
  });

  it('never lets two bubbles, two labels, or a bubble and a label overlap, and keeps them all inside', () => {
    for (const count of [1, 7, 30, 60, 85]) {
      const { specs, edges } = many(count);
      const map = mapClusters({ edges }, clustersOf(specs));
      const boxes = boxesOf(map).flatMap(({ bubble, label }, at) => [{ at, box: bubble }, { at, box: label }]);
      for (let i = 0; i < boxes.length; i++) {
        const a = boxes[i];
        if (!a) continue;
        expect(a.box.left).toBeGreaterThanOrEqual(0);
        expect(a.box.top).toBeGreaterThanOrEqual(0);
        expect(a.box.right).toBeLessThanOrEqual(map.width);
        expect(a.box.bottom).toBeLessThanOrEqual(map.height);
        for (let j = i + 1; j < boxes.length; j++) {
          const b = boxes[j];
          if (b && b.at !== a.at && meet(a.box, b.box)) expect.fail(`${String(count)} clusters: bubble ${String(a.at)} meets bubble ${String(b.at)}`);
        }
      }
    }
  });

  it('gives a label the room its text needs, up to the widest, and at least its bubble\'s width', () => {
    const map = mapClusters({ edges: [] }, clustersOf([{ size: 400, name: 'Ab' }, { size: 5, name: 'Storia della Repubblica di Venezia e dei suoi domini di terraferma' }, { size: 5, name: 'Roma' }]));
    const [big, long, short] = map.bubbles;
    expect(big?.labelWidth).toBe(2 * MAP_PARAMS.maxRadius);
    expect(long?.labelWidth).toBe(MAP_PARAMS.maxLabelWidth);
    // "5 subjects" is longer than "Roma".
    expect(short?.labelWidth).toBe(Math.ceil(subjectCount(5).length * MAP_PARAMS.charWidth * MAP_PARAMS.fontSize));
  });

  it('sets the unconnected groups apart, below every connected cluster', () => {
    const { specs, edges } = many(40);
    const clustering = clustersOf(specs);
    const map = mapClusters({ edges }, clustering);
    const boxes = boxesOf(map);
    const apartTop = map.apartTop ?? Number.NaN;
    expect(map.apartCaption).toBeLessThan(apartTop);
    map.bubbles.forEach((bubble, at) => {
      const box = boxes[at];
      if (!box) return;
      if (clustering.clusters[bubble.cluster]?.unconnected === true) expect(box.bubble.top).toBeGreaterThanOrEqual(apartTop);
      // The caption has the gap above the groups to itself.
      else expect(box.label.bottom).toBeLessThanOrEqual(apartTop - MAP_PARAMS.apartGap);
    });
  });

  it('places groups set apart at the top when nothing else is drawn, with room for their caption', () => {
    const map = mapClusters({ edges: [] }, clustersOf([{ size: 10, unconnected: true }, { size: 6, unconnected: true }]));
    expect(map.apartTop).toBe(MAP_PARAMS.margin + MAP_PARAMS.apartGap);
    expect(map.apartCaption).toBeGreaterThan(MAP_PARAMS.fontSize);
    expect(map.bubbles.every((bubble) => bubble.y - bubble.r >= (map.apartTop ?? Infinity))).toBe(true);
  });

  it('places a cluster as near as it can be to the one it is most connected to', () => {
    // E is placed last but one, connected only to D; F, the smallest, only to E.
    const specs = [{ size: 60 }, { size: 50 }, { size: 40 }, { size: 30 }, { size: 20 }, { size: 10 }];
    const edges = [edge(0, 1, 1), edge(0, 2, 1), edge(1, 3, 1), edge(2, 3, 0.5), edge(3, 4, 5), edge(4, 5, 9)];
    const map = mapClusters({ edges }, clustersOf(specs));
    const distance = (a: number, b: number): number => {
      const [p, q] = [map.bubbles[a], map.bubbles[b]];
      return p && q ? Math.hypot(p.x - q.x, p.y - q.y) : Infinity;
    };
    const nearestTo = (at: number, among: number[]): number => among.filter((other) => other !== at).sort((a, b) => distance(at, a) - distance(at, b))[0] ?? -1;
    expect(nearestTo(5, [0, 1, 2, 3, 4])).toBe(4);
    // Of the clusters placed before it.
    expect(nearestTo(4, [0, 1, 2, 3])).toBe(3);
  });

  it('keeps each bubble\'s strongest connections, adding up the edges between two clusters, the heaviest first', () => {
    const specs = [{ size: 50 }, { size: 40 }, { size: 30 }, { size: 20 }, { size: 10 }];
    // 0 has four neighbours; its weakest, 4, is kept only because it is among 4's own strongest.
    const edges = [edge(0, 1, 2), edge(1, 0, 3), edge(0, 2, 4), edge(0, 3, 3), edge(0, 4, 1), edge(1, 2, 0.5), edge(2, 3, 0.2), edge(1, 1, 7)];
    const map = mapClusters({ edges }, clustersOf(specs), { ...MAP_PARAMS, linksPerBubble: 3 });
    expect(map.links).toEqual([
      { a: 0, b: 1, weight: 5 },
      { a: 0, b: 2, weight: 4 },
      { a: 0, b: 3, weight: 3 },
      { a: 0, b: 4, weight: 1 },
      { a: 1, b: 2, weight: 0.5 },
      { a: 2, b: 3, weight: 0.2 },
    ]);
    const fewer = mapClusters({ edges }, clustersOf(specs), { ...MAP_PARAMS, linksPerBubble: 1 });
    expect(fewer.links).toEqual([
      { a: 0, b: 1, weight: 5 },
      { a: 0, b: 2, weight: 4 },
      { a: 0, b: 3, weight: 3 },
      { a: 0, b: 4, weight: 1 },
    ]);
  });

  it('gives the same map for the same clusters', () => {
    const { specs, edges } = many(70);
    expect(mapClusters({ edges }, clustersOf(specs))).toEqual(mapClusters({ edges }, clustersOf(specs)));
  });
});
