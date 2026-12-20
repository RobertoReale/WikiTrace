// What the renderer decides without sigma (src/ui/graph/drawing.ts): subjects grow with their
// visits up to a cap, edges with their weight up to a limit, a cluster's centre is its members'
// mean, and the names written over a zoomed-out graph are the biggest clusters', shortened, on the
// screen and never over one another.

import { describe, expect, it } from 'vitest';
import {
  clusterCentres,
  edgeSize,
  MAX_CLUSTER_NAMES,
  MAX_NAME_CHARS,
  NAMED_CLUSTER_MIN_SIZE,
  nameFontSize,
  nodeSize,
  placeClusterNames,
  shortName,
  SIZE_VISITS_CAP,
  type NameCandidate,
  type PlacedName,
} from '../../src/ui/graph/drawing';

describe('sizes', () => {
  it('draws a subject bigger the more it was visited, and no bigger past the cap', () => {
    expect(nodeSize(4)).toBeGreaterThan(nodeSize(1));
    expect(nodeSize(100)).toBeGreaterThan(nodeSize(4));
    expect(nodeSize(SIZE_VISITS_CAP * 10)).toBe(nodeSize(SIZE_VISITS_CAP));
    // A subject with no visit in the period is still drawn.
    expect(nodeSize(0)).toBe(nodeSize(1));
    expect(nodeSize(0)).toBeGreaterThan(0);
  });

  it('draws an edge thicker the heavier it is, within limits', () => {
    expect(edgeSize(2)).toBeGreaterThan(edgeSize(0.5));
    expect(edgeSize(0)).toBeGreaterThan(0);
    expect(edgeSize(1000)).toBe(edgeSize(100));
  });
});

describe('clusterCentres', () => {
  it("is the mean of each cluster's members", () => {
    const xy = [0, 0, 2, 4, 10, 10, 20, 30];
    const centres = clusterCentres(xy, [0, 0, 1, 1], 2);
    expect(Array.from(centres)).toEqual([1, 2, 15, 20]);
  });

  it('has no centre for a cluster without members, and skips positions that are not numbers', () => {
    const centres = clusterCentres([1, 1, NaN, 5, 3, 3], [1, 1, 1], 3);
    expect(Number.isNaN(centres[0])).toBe(true);
    expect([centres[2], centres[3]]).toEqual([2, 2]);
    expect(Number.isNaN(centres[4])).toBe(true);
  });
});

describe('shortName', () => {
  it('keeps a short name as it is', () => {
    expect(shortName('Entropia, Calore, Temperatura')).toBe('Entropia, Calore, Temperatura');
  });

  it('cuts a long name at a word, without a trailing comma, and adds an ellipsis', () => {
    const name = 'Cosa cambia con Lingua Trogui, Cosa cambia con Posimiino (romanzo), Cosa cambia con Loludeani';
    const short = shortName(name);
    expect(short.length).toBeLessThanOrEqual(MAX_NAME_CHARS);
    expect(short).toBe('Cosa cambia con Lingua Trogui…');
    expect(name.startsWith(short.slice(0, -1))).toBe(true);
  });

  it('cuts a name with no space in its first half inside the word', () => {
    const short = shortName('Pneumonoultramicroscopicsilicovolcanoconiosi e altro');
    expect(short).toHaveLength(MAX_NAME_CHARS);
    expect(short.endsWith('…')).toBe(true);
  });
});

describe('placeClusterNames', () => {
  const W = 800;
  const H = 600;
  const candidate = (index: number, size: number, x: number, y: number, text = `Cluster ${String(index)}`): NameCandidate => ({ index, text, size, x, y });

  const overlap = (a: PlacedName, b: PlacedName): boolean =>
    Math.abs(a.x - b.x) * 2 < a.width + b.width && Math.abs(a.y - b.y) * 2 < a.height + b.height;

  it('names the bigger of two clusters whose names would overlap', () => {
    const placed = placeClusterNames([candidate(0, 10, 400, 300), candidate(1, 50, 405, 302)], W, H);
    expect(placed.map((name) => name.index)).toEqual([1]);
  });

  it('names clusters far apart, the biggest first, in bigger type', () => {
    const placed = placeClusterNames([candidate(0, 10, 200, 100), candidate(1, 300, 600, 500)], W, H);
    expect(placed.map((name) => name.index)).toEqual([1, 0]);
    expect(placed[0]?.fontSize).toBeGreaterThan(placed[1]?.fontSize ?? Infinity);
    expect(nameFontSize(NAMED_CLUSTER_MIN_SIZE)).toBe(11);
    expect(nameFontSize(1_000_000)).toBe(15);
  });

  it('leaves out small clusters, empty names, centres that are not numbers and names off the screen', () => {
    const placed = placeClusterNames(
      [
        candidate(0, NAMED_CLUSTER_MIN_SIZE - 1, 100, 100),
        candidate(1, 20, 300, 100, '  '),
        candidate(2, 20, NaN, 100),
        candidate(3, 20, -50, 300),
        candidate(4, 20, 400, H + 5),
        candidate(5, 20, 400, 300),
      ],
      W,
      H,
    );
    expect(placed.map((name) => name.index)).toEqual([5]);
  });

  it('places at most the maximum, never two over each other, every box on the screen', () => {
    const many: NameCandidate[] = [];
    for (let i = 0; i < 400; i++) many.push(candidate(i, 5 + (i % 37), (i * 97) % W, (i * 53) % H, `Subject number ${String(i)}`));
    const placed = placeClusterNames(many, W, H);
    expect(placed.length).toBeGreaterThan(5);
    expect(placed.length).toBeLessThanOrEqual(MAX_CLUSTER_NAMES);
    for (const [i, a] of placed.entries()) {
      expect(a.x - a.width / 2).toBeGreaterThanOrEqual(0);
      expect(a.y + a.height / 2).toBeLessThanOrEqual(H);
      for (const b of placed.slice(i + 1)) expect(overlap(a, b)).toBe(false);
    }
    expect(placeClusterNames(many, W, H, 3)).toHaveLength(3);
  });

  it('writes the shortened name', () => {
    const long = 'Il caso Abbazia di Lerodorani, La storia di Abbazia di Bifoteino, Fosii Abbey';
    const [placed] = placeClusterNames([candidate(0, 40, 400, 300, long)], W, H);
    expect(placed?.text).toBe(shortName(long));
  });
});
