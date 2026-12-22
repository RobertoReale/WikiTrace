// Which rows of the Library's table are in the page (PLAN.md task 6.1): those in view and a few on
// each side, never more than `MAX_RENDERED`, whatever the archive's size or the window's height.
// v1 made a row for every page and made them all again on every key press (`renderList`).

/** Every row is this tall, so that a row's place is its index times the height. */
export const ROW_HEIGHT = 48;

/** Rows made beyond each edge of the view, so that a quick scroll shows no gap. */
export const OVERSCAN = 8;

/** The most rows in the page at once, even on a very tall window. */
export const MAX_RENDERED = 90;

export interface RowWindow {
  /** The first row made, by index. */
  start: number;
  /** One past the last row made. */
  end: number;
}

/** The rows to make for a view `height` pixels tall scrolled to `scrollTop`, of `total` rows. */
export function rowWindow(scrollTop: number, height: number, total: number): RowWindow {
  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const shown = Math.ceil(Math.max(0, height) / ROW_HEIGHT) + 2 * OVERSCAN;
  const end = Math.min(total, first + Math.min(shown, MAX_RENDERED));
  // At the bottom, the window keeps its size by starting earlier.
  const start = Math.max(0, Math.min(first, end - Math.min(shown, MAX_RENDERED)));
  return { start, end };
}

/** The scroll position that brings row `index` into a view `height` tall now at `scrollTop`, or `scrollTop` when it is in view. */
export function scrollToShow(index: number, scrollTop: number, height: number, header = 0): number {
  const top = index * ROW_HEIGHT;
  const bottom = top + ROW_HEIGHT;
  if (top < scrollTop) return top;
  if (bottom > scrollTop + height - header) return bottom - height + header;
  return scrollTop;
}
