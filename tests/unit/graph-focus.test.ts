// Focus's neighbourhood (PLAN.md task 5.5, src/graph/focus.ts), without a page: the subjects one
// and two steps away, ranked by the strength of their tie to the subject in the centre, the
// heaviest kept up to the limit with the rest counted, a subject two steps away never kept without
// the neighbour it is reached through, and the same picture for the same build, with no two
// subjects on top of each other. And Focus's address and words (src/ui/graph/address.ts,
// src/ui/graph/focus-words.ts).

import { describe, expect, it } from 'vitest';
import type { GraphEdge, GraphNode } from '../../src/graph/build';
import { focusOn, type FocusInput } from '../../src/graph/focus';
import { FOCUS_PARAMS } from '../../src/graph/params';
import { focusHash, focusStateOfHash } from '../../src/ui/graph/address';
import { focusSummary, hiddenNote } from '../../src/ui/graph/focus-words';

function node(id: string): GraphNode {
  return { id, label: id, pages: [`wiki:it:${id}`], sites: ['wikipedia'], visits: 1, firstVisit: 0, lastVisit: 0 };
}

function trail(source: string, target: string, weight: number): GraphEdge {
  return { type: 'trail', source, target, weight, reason: { times: 1, inferred: 0 } };
}

function link(source: string, target: string, weight: number): GraphEdge {
  return { type: 'link', source, target, weight, reason: { both: false } };
}

function buildOf(edges: GraphEdge[], extra: string[] = []): FocusInput {
  const ids = new Set(extra);
  for (const edge of edges) {
    ids.add(edge.source);
    ids.add(edge.target);
  }
  return { nodes: [...ids].sort().map(node), edges };
}

/**
 * C is the centre. A, B and D are one step away; E and F two, through A and B; G three, through E.
 * H and I are apart from all of them.
 */
const SMALL = buildOf(
  [trail('C', 'A', 2), link('B', 'C', 1), trail('D', 'C', 0.5), trail('A', 'E', 1), link('B', 'F', 3), trail('E', 'G', 1), trail('H', 'I', 1)],
  ['Lonely'],
);

const ids = (focus: ReturnType<typeof focusOn>, steps?: number) => (focus?.subjects ?? []).filter((s) => steps === undefined || s.steps === steps).map((s) => s.id);

describe('focusOn', () => {
  it('has the subject in the centre first, then its neighbours one step away, the heaviest first', () => {
    const focus = focusOn(SMALL, 'C', 1);
    expect(ids(focus)).toEqual(['C', 'A', 'B', 'D']);
    expect(focus?.subjects[0]).toEqual({ id: 'C', steps: 0, weight: 0 });
    expect(focus?.found).toEqual({ one: 3, two: 0 });
    expect(focus?.shown).toEqual({ one: 3, two: 0 });
  });

  it('reaches two steps when asked, and never three', () => {
    const focus = focusOn(SMALL, 'C', 2);
    expect(ids(focus, 1)).toEqual(['A', 'B', 'D']);
    expect(ids(focus, 2).sort()).toEqual(['E', 'F']);
    expect(ids(focus)).not.toContain('G');
    expect(ids(focus)).not.toContain('H');
    expect(focus?.found).toEqual({ one: 3, two: 2 });
  });

  it('weighs a subject two steps away by the weaker edge of its strongest path, and names the neighbour it goes through', () => {
    const focus = focusOn(SMALL, 'C', 2);
    // F: through B, min(1, 3) = 1. E: through A, min(2, 1) = 1.
    expect(focus?.subjects.find((s) => s.id === 'F')).toEqual({ id: 'F', steps: 2, weight: 1, via: 'B' });
    expect(focus?.subjects.find((s) => s.id === 'E')).toEqual({ id: 'E', steps: 2, weight: 1, via: 'A' });
  });

  it('adds up the edges between the same two subjects', () => {
    const focus = focusOn(buildOf([trail('C', 'A', 1), trail('A', 'C', 1), link('A', 'C', 0.5), trail('C', 'B', 2)]), 'C', 1);
    expect(focus?.subjects.find((s) => s.id === 'A')?.weight).toBe(2.5);
    expect(ids(focus)).toEqual(['C', 'A', 'B']);
  });

  it('keeps the heaviest up to the limit, the centre included, and counts the others', () => {
    const edges = [
      ...Array.from({ length: 5 }, (_, i) => trail('C', `heavy${String(i)}`, 2)),
      ...Array.from({ length: 4 }, (_, i) => trail('C', `light${String(i)}`, 1)),
    ];
    const focus = focusOn(buildOf(edges), 'C', 1, { ...FOCUS_PARAMS, maxSubjects: 6 });
    expect(ids(focus)).toEqual(['C', 'heavy0', 'heavy1', 'heavy2', 'heavy3', 'heavy4']);
    expect(focus?.found).toEqual({ one: 9, two: 0 });
    expect(focus?.shown).toEqual({ one: 5, two: 0 });
  });

  it('keeps a subject two steps away only with the neighbour it is reached through, even when the limit cuts between them', () => {
    // The path to X through P is as strong as P itself; at the limit, P comes first.
    const build = buildOf([trail('C', 'P', 1), trail('P', 'X', 5), trail('C', 'Q', 1)]);
    for (let max = 1; max <= 4; max++) {
      const focus = focusOn(build, 'C', 2, { ...FOCUS_PARAMS, maxSubjects: max });
      for (const subject of focus?.subjects ?? []) {
        if (subject.via !== undefined) expect(ids(focus)).toContain(subject.via);
      }
    }
    expect(ids(focusOn(build, 'C', 2, { ...FOCUS_PARAMS, maxSubjects: 3 }))).toEqual(['C', 'P', 'Q']);
  });

  it('draws only the edges between subjects shown, in the build\'s order', () => {
    const focus = focusOn(SMALL, 'C', 1);
    expect(focus?.edges.map((e) => SMALL.edges[e])).toEqual([SMALL.edges[0], SMALL.edges[1], SMALL.edges[2]]);
  });

  it('shows a subject with no neighbours alone, and knows no subject outside the build', () => {
    const focus = focusOn(SMALL, 'Lonely', 2);
    expect(ids(focus)).toEqual(['Lonely']);
    expect(Array.from(focus?.xy ?? [])).toEqual([0, 0]);
    expect(focusOn(SMALL, 'Nobody', 1)).toBeNull();
  });

  it('puts the centre at the middle, each ring at its own distance, a subject two steps away beside its neighbour, and no two subjects together', () => {
    const edges = [
      ...Array.from({ length: 12 }, (_, i) => trail('C', `n${String(i)}`, 3)),
      ...Array.from({ length: 60 }, (_, i) => trail(`n${String(i % 12)}`, `m${String(i)}`, 1)),
    ];
    const focus = focusOn(buildOf(edges), 'C', 2);
    if (!focus) throw new Error('no focus');
    const at = (i: number): [number, number] => [focus.xy[2 * i] ?? NaN, focus.xy[2 * i + 1] ?? NaN];
    expect(at(0)).toEqual([0, 0]);
    const radius = (i: number) => Math.hypot(...at(i));
    const inner = new Set(focus.subjects.flatMap((s, i) => (s.steps === 1 ? [radius(i).toFixed(3)] : [])));
    const outer = new Set(focus.subjects.flatMap((s, i) => (s.steps === 2 ? [radius(i).toFixed(3)] : [])));
    expect(inner.size).toBe(1);
    expect(outer.size).toBe(1);
    expect(Number([...outer][0])).toBeGreaterThan(Number([...inner][0]));
    for (let i = 0; i < focus.subjects.length; i++) {
      for (let j = i + 1; j < focus.subjects.length; j++) {
        const [xi, yi] = at(i);
        const [xj, yj] = at(j);
        expect(Math.hypot(xi - xj, yi - yj)).toBeGreaterThanOrEqual(FOCUS_PARAMS.spacing * 0.99);
      }
    }
    // Each subject two steps away is nearer, in angle, to the neighbour it goes through than to any other.
    const angle = (i: number) => Math.atan2(at(i)[1], at(i)[0]);
    const gap = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
    const indexOf = new Map(focus.subjects.map((s, i) => [s.id, i]));
    focus.subjects.forEach((s, i) => {
      if (s.via === undefined) return;
      const own = gap(angle(i), angle(indexOf.get(s.via) ?? -1));
      for (const other of focus.subjects) {
        if (other.steps === 1 && other.id !== s.via) expect(own).toBeLessThanOrEqual(gap(angle(i), angle(indexOf.get(other.id) ?? -1)));
      }
    });
  });

  it('gives the same subjects and places for the same build, in any edge order', () => {
    const a = focusOn(SMALL, 'C', 2);
    const b = focusOn(buildOf([...SMALL.edges].reverse(), ['Lonely']), 'C', 2);
    expect(b?.subjects).toEqual(a?.subjects);
    expect(Array.from(b?.xy ?? [])).toEqual(Array.from(a?.xy ?? []));
  });
});

describe('Focus in the address', () => {
  it('reads and writes the subject and the steps, two steps written as none', () => {
    expect(focusStateOfHash('#/focus?subject=Q11')).toEqual({ subject: 'Q11', steps: 2 });
    expect(focusStateOfHash('#/focus?subject=Q11&steps=1')).toEqual({ subject: 'Q11', steps: 1 });
    expect(focusStateOfHash('#/focus')).toEqual({ steps: 2 });
    // Steps the address cannot mean are the default.
    expect(focusStateOfHash('#/focus?subject=Q11&steps=7')).toEqual({ subject: 'Q11', steps: 2 });
    // Another tab's address names no subject of Focus.
    expect(focusStateOfHash('#/explore?subject=Q11')).toEqual({ steps: 2 });
    expect(focusHash({ subject: 'Q11', steps: 2 })).toBe('#/focus?subject=Q11');
    expect(focusHash({ subject: 'Q11', steps: 1 })).toBe('#/focus?subject=Q11&steps=1');
    expect(focusHash({ steps: 2 })).toBe('#/focus');
    // A page key as a subject goes there and back.
    const key = 'ilpost:2026/03/01/regata-inverno';
    expect(focusStateOfHash(focusHash({ subject: key, steps: 1 }))).toEqual({ subject: key, steps: 1 });
  });
});

describe('what Focus says', () => {
  it('counts the subjects at each distance', () => {
    expect(focusSummary({ found: { one: 3, two: 0 }, shown: { one: 3, two: 0 } }, 1)).toBe('3 subjects one step away');
    expect(focusSummary({ found: { one: 1, two: 2 }, shown: { one: 1, two: 2 } }, 2)).toBe('1 subject one step away · 2 two steps away');
  });

  it('says how many neighbours the limit hides, and nothing when it hides none', () => {
    expect(hiddenNote({ found: { one: 160, two: 0 }, shown: { one: 149, two: 0 } })).toBe(
      '11 more neighbours, with weaker connections, are hidden: Focus shows at most 150 subjects, the strongest 149 of 160 neighbours here.',
    );
    expect(hiddenNote({ found: { one: 100, two: 50 }, shown: { one: 100, two: 49 } })).toMatch(/^1 more neighbour, with weaker connections, is hidden: .* the strongest 149 of 150 neighbours here\.$/);
    expect(hiddenNote({ found: { one: 3, two: 3 }, shown: { one: 3, two: 3 } })).toBe('');
  });
});
