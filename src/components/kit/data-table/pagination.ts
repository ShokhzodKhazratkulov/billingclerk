/**
 * DataTable v2 pagination math — pure, no antd `pagination` component used
 * (v2 keeps v1's Prev/Next + "X–Y of N" chrome; antd's `pagination` prop is
 * always explicitly `false`, satisfying the antd Table law that pagination
 * must never be left at its silently-truncating default of 10, C-15).
 */

/** "All" sentinel for the page-size selector — mirrors v1's ALL_PAGE_SIZE.
 *  Rows above VIRTUALIZE_THRESHOLD render windowed via antd `virtual`, so
 *  "All" doesn't mean "mount everything unwindowed." */
export const ALL_PAGE_SIZE = 5000;
export const DEFAULT_PAGE_SIZE_OPTIONS = [25, 50, 100, ALL_PAGE_SIZE];

/** Above this many rows on the current "page," antd `virtual` engages
 *  (gated additionally on no sub-rows + this being the scroller — see
 *  core.tsx). Same threshold as v1. */
export const VIRTUALIZE_THRESHOLD = 200;

/**
 * Page-reset-on-shrink (parity item 11 half): when a filter/search/data
 * change drops the row count below the current page's start, the user would
 * be stranded on an empty page. Returns the page index to snap to (always 0
 * today), or null when no reset is needed.
 */
export function computePageReset(
  pageIndex: number,
  pageSize: number,
  totalRows: number
): number | null {
  if (pageIndex > 0 && pageIndex * pageSize >= totalRows) return 0;
  return null;
}

/**
 * Mobile page-size clamp: the card fork is un-virtualized, so an "All"
 * (5000) page size chosen on desktop would mount a whole large page of
 * cards when the viewport narrows to a phone. Returns the size to clamp
 * down to, or null when no clamp is needed.
 */
export function computeMobileClamp(
  isMobile: boolean,
  pageSize: number,
  fallback = 100
): number | null {
  return isMobile && pageSize >= ALL_PAGE_SIZE ? fallback : null;
}

/**
 * Convert the selector's "All" sentinel into the real single-page size.
 * The table remains DOM-bounded because antd virtualization engages above
 * VIRTUALIZE_THRESHOLD; this value only makes slicing, range copy and page
 * controls agree about the page's membership.
 */
export function effectivePageSize(pageSize: number, totalRows: number): number {
  return pageSize >= ALL_PAGE_SIZE ? Math.max(totalRows, 1) : pageSize;
}

export function computeRange(
  pageIndex: number,
  pageSize: number,
  totalRows: number
): { firstRow: number; lastRow: number } {
  const firstRow = totalRows === 0 ? 0 : pageIndex * pageSize + 1;
  const lastRow = Math.min((pageIndex + 1) * pageSize, totalRows);
  return { firstRow, lastRow };
}

export function pageCount(pageSize: number, totalRows: number): number {
  return pageSize <= 0 ? 1 : Math.max(1, Math.ceil(totalRows / pageSize));
}
