// Two-Up Spread reading geometry (pure, no imports) — Node `node --test` can
// import this file directly with type stripping.
//
// Single-page mode: one page per row (the existing default).
// Spread mode: fixed book-style pairs [0,1], [2,3], …; an odd last page sits
// alone in the final row. Page navigation steps by whole spreads so a reader
// never lands in the middle of a pair.

export type PageViewMode = 'single' | 'spread';

/** Number of rows (virtualized units) for a document in the given mode. */
export function rowCount(pageCount: number, mode: PageViewMode): number {
  if (!(pageCount > 0)) return 0;
  return mode === 'spread' ? Math.ceil(pageCount / 2) : pageCount;
}

/** First page position of the fixed spread containing `page` (even). */
export function spreadStart(page: number, pageCount: number): number {
  if (!(pageCount > 0)) return 0;
  const clamped = Math.min(Math.max(0, Math.floor(page)), pageCount - 1);
  return Math.floor(clamped / 2) * 2;
}

/** Page positions shown together for the spread containing `page`. */
export function spreadPages(page: number, pageCount: number): number[] {
  if (!(pageCount > 0)) return [];
  const start = spreadStart(page, pageCount);
  return start + 1 < pageCount ? [start, start + 1] : [start];
}

/** Row index that contains `page` in the chosen mode. */
export function pageRowIndex(page: number, pageCount: number, mode: PageViewMode): number {
  if (!(pageCount > 0)) return 0;
  const clamped = Math.min(Math.max(0, Math.floor(page)), pageCount - 1);
  return mode === 'spread' ? Math.floor(clamped / 2) : clamped;
}

/** Page positions belonging to a row (0..rowCount-1). */
export function rowPagePositions(row: number, pageCount: number, mode: PageViewMode): number[] {
  if (!(pageCount > 0) || row < 0 || row >= rowCount(pageCount, mode)) return [];
  if (mode === 'single') return [row];
  const first = row * 2;
  return first + 1 < pageCount ? [first, first + 1] : [first];
}

/**
 * Target page after pressing next/previous in spread mode. Always lands on the
 * start of a spread, clamped to the document; a lone odd last page is a valid
 * stopping point. `delta === 0` returns the current spread's start.
 */
export function spreadStepTarget(current: number, delta: number, pageCount: number): number {
  if (!(pageCount > 0)) return 0;
  const start = spreadStart(current, pageCount);
  if (delta === 0) return start;
  const step = delta > 0 ? 2 : -2;
  const lastStart = Math.floor((pageCount - 1) / 2) * 2;
  return Math.min(Math.max(0, start + step), lastStart);
}
