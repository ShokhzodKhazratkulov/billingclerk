import { describe, expect, it } from "vitest";
import {
  ALL_PAGE_SIZE,
  computeMobileClamp,
  computePageReset,
  computeRange,
  effectivePageSize,
  pageCount,
} from "./pagination";

describe("computePageReset — page-reset-on-shrink", () => {
  it("no reset needed when the current page still holds rows", () => {
    // page 1 (0-based) starts at row 25; 40 total rows still reach into it.
    expect(computePageReset(1, 25, 40)).toBeNull();
  });
  it("resets to 0 when a filter drops total rows below the current page's start", () => {
    // page 2 (0-based), pageSize 25 -> starts at row 50; only 10 rows left.
    expect(computePageReset(2, 25, 10)).toBe(0);
  });
  it("page 0 never resets (it is always valid, even with zero rows)", () => {
    expect(computePageReset(0, 25, 0)).toBeNull();
  });
  it("exactly at the boundary (pageIndex*pageSize === totalRows) still resets", () => {
    expect(computePageReset(2, 25, 50)).toBe(0);
  });
});

describe("computeMobileClamp", () => {
  it("clamps the 'All' sentinel down to the fallback on mobile", () => {
    expect(computeMobileClamp(true, ALL_PAGE_SIZE)).toBe(100);
  });
  it("respects a custom fallback", () => {
    expect(computeMobileClamp(true, ALL_PAGE_SIZE, 50)).toBe(50);
  });
  it("does not clamp a bounded page size on mobile", () => {
    expect(computeMobileClamp(true, 25)).toBeNull();
  });
  it("does not clamp 'All' on desktop", () => {
    expect(computeMobileClamp(false, ALL_PAGE_SIZE)).toBeNull();
  });
});

describe("computeRange", () => {
  it("zero rows -> 0-0", () => {
    expect(computeRange(0, 25, 0)).toEqual({ firstRow: 0, lastRow: 0 });
  });
  it("first page, partial", () => {
    expect(computeRange(0, 25, 10)).toEqual({ firstRow: 1, lastRow: 10 });
  });
  it("second page, clipped to totalRows", () => {
    expect(computeRange(1, 25, 30)).toEqual({ firstRow: 26, lastRow: 30 });
  });
});

describe("effectivePageSize", () => {
  it("keeps bounded page sizes unchanged", () => {
    expect(effectivePageSize(100, 5_001)).toBe(100);
  });

  it("makes the All sentinel one coherent page even above 5,000 rows", () => {
    const size = effectivePageSize(ALL_PAGE_SIZE, 5_001);
    expect(size).toBe(5_001);
    expect(computeRange(0, size, 5_001)).toEqual({ firstRow: 1, lastRow: 5_001 });
    expect(pageCount(size, 5_001)).toBe(1);
  });

  it("uses a non-zero size for an empty All page", () => {
    expect(effectivePageSize(ALL_PAGE_SIZE, 0)).toBe(1);
  });
});

describe("pageCount", () => {
  it("exact multiple", () => {
    expect(pageCount(25, 50)).toBe(2);
  });
  it("partial last page rounds up", () => {
    expect(pageCount(25, 51)).toBe(3);
  });
  it("zero rows is still 1 page (never 0 — avoids a divide-by-zero page index)", () => {
    expect(pageCount(25, 0)).toBe(1);
  });
  it("a zero/negative pageSize never divides by zero", () => {
    expect(pageCount(0, 10)).toBe(1);
  });
});
