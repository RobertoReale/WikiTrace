// Which sessions of the Trails list are in the page (PLAN.md task 6.2): those near the view, found
// from each item's height. Sessions differ in height, so a height is estimated from the number of
// visits until the item has been in the page and measured. Without this, two years of sessions
// put tens of thousands of elements in the page, and every batch read made it slower
// (docs/decisions.md, 6.2).

import type { TrailItem } from '../../core/sessions';

/** Space between two items, in px, counted in their heights (`.trails-list > *` in dashboard.css). */
export const ITEM_GAP = 10;

/** How far beyond each edge of the view items are kept in the page, in px, so that a quick scroll shows no gap. */
export const OVERSCAN_PX = 1200;

/** A first guess at an item's height with its gap, in px: a header, then a line per visit; a fold of one-page sessions starts closed. */
export function estimateHeight(item: TrailItem): number {
  return item.kind === 'day' ? 44 + ITEM_GAP : 52 + 25 * item.session.visits.length + ITEM_GAP;
}

/** Where each item starts, and as a last entry where the last ends. */
export function offsetsOf(heights: readonly number[]): Float64Array {
  const offsets = new Float64Array(heights.length + 1);
  for (let i = 0; i < heights.length; i++) offsets[i + 1] = (offsets[i] ?? 0) + (heights[i] ?? 0);
  return offsets;
}

/** The first index whose item ends after `y`: a binary search over `offsets`. */
function firstEndingAfter(offsets: Float64Array, y: number): number {
  let low = 0;
  let high = offsets.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((offsets[middle + 1] ?? Infinity) > y) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** The items, from `start` to one before `end`, that meet the stretch from `top` to `bottom` of the list. */
export function itemWindow(offsets: Float64Array, top: number, bottom: number): { start: number; end: number } {
  const count = offsets.length - 1;
  if (count <= 0) return { start: 0, end: 0 };
  const start = Math.min(firstEndingAfter(offsets, Math.max(0, top)), count - 1);
  let end = Math.max(start + 1, firstEndingAfter(offsets, bottom) + 1);
  if (end > count) end = count;
  return { start, end };
}
