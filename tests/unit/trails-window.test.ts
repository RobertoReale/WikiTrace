import { describe, expect, it } from 'vitest';
import { sessionOf, type TrailItem } from '../../src/core/sessions';
import { estimateHeight, ITEM_GAP, itemWindow, offsetsOf } from '../../src/ui/trails/window';

describe('the Trails list window', () => {
  it('places each item after the ones before it', () => {
    expect([...offsetsOf([10, 20, 30])]).toEqual([0, 10, 30, 60]);
    expect([...offsetsOf([])]).toEqual([0]);
  });

  it('keeps only the items that meet the stretch asked for', () => {
    // Items of 100 px: 0–100, 100–200, …, 900–1000.
    const offsets = offsetsOf(Array.from({ length: 10 }, () => 100));
    expect(itemWindow(offsets, 0, 250)).toEqual({ start: 0, end: 3 });
    expect(itemWindow(offsets, 150, 450)).toEqual({ start: 1, end: 5 });
    expect(itemWindow(offsets, 200, 300)).toEqual({ start: 2, end: 4 });
    // Above the list and past its end.
    expect(itemWindow(offsets, -500, 50)).toEqual({ start: 0, end: 1 });
    expect(itemWindow(offsets, 5_000, 6_000)).toEqual({ start: 9, end: 10 });
    expect(itemWindow(offsetsOf([]), 0, 100)).toEqual({ start: 0, end: 0 });
  });

  it('keeps a few items of a long list, wherever it is scrolled to', () => {
    const offsets = offsetsOf(Array.from({ length: 7_000 }, (_, i) => 60 + (i % 7) * 40));
    for (const top of [0, 100_000, 300_000, (offsets[7_000] ?? 0) - 900]) {
      const { start, end } = itemWindow(offsets, top - 1_200, top + 900 + 1_200);
      expect(end - start).toBeLessThan(100);
      expect(offsets[start] ?? Infinity).toBeLessThanOrEqual(Math.max(0, top - 1_200));
      expect(offsets[end] ?? 0).toBeGreaterThanOrEqual(Math.min(offsets[7_000] ?? 0, top + 2_100));
    }
  });

  it('estimates a session by its visits and a closed fold as a line', () => {
    const session = sessionOf([
      { page: 'a', time: 0, how: 'typed' },
      { page: 'b', time: 1, how: 'link', from: 'a' },
    ]);
    const one: TrailItem = { kind: 'session', key: 's', session };
    const fold: TrailItem = { kind: 'day', key: 'd', day: '2026-05-12', sessions: [session] };
    expect(estimateHeight(one)).toBeGreaterThan(estimateHeight(fold));
    expect(estimateHeight(fold)).toBeGreaterThan(ITEM_GAP);
  });
});
