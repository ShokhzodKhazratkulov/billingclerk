import { describe, it, expect } from "vitest";
import { lineSumMismatch, readStatedTotalCents, type LineForSum } from "./line-sum";

/**
 * line-sum.ts — guard 2 (PR-3): cross-foot a blob's per-line amounts against the total the
 * document STATES. A mismatch means the extractor mis-mapped a column across the whole table
 * (the ACV header-ref bug's cousin), so EVERY row of the blob is unverified. An absent total
 * is a no-op (guard 1 still grounds each amount).
 */
describe("lineSumMismatch", () => {
  const line = (amountCents: number | null, statedTotalCents: number | null): LineForSum => ({
    amountCents,
    statedTotalCents,
  });

  it("sum == total → no mismatch (verified)", () => {
    // Two lines $200 + $240 = $440 stated total.
    expect(lineSumMismatch([line(20000, 44000), line(24000, 44000)])).toBe(false);
  });

  it("single line whose amount == the stated total → no mismatch (the ACV $440 case)", () => {
    expect(lineSumMismatch([line(44000, 44000)])).toBe(false);
  });

  it("sum != total → mismatch (flags ALL rows of the blob)", () => {
    // The extractor read Amount Due on one line instead of Payment Amt → sum overshoots.
    expect(lineSumMismatch([line(20000, 44000), line(30000, 44000)])).toBe(true);
  });

  it("a dropped line → sum short of total → mismatch", () => {
    // Total says $440 but only one $200 line was extracted.
    expect(lineSumMismatch([line(20000, 44000)])).toBe(true);
  });

  it("ABSENT total (null on all lines) → no-op → false", () => {
    expect(lineSumMismatch([line(20000, null), line(24000, null)])).toBe(false);
  });

  it("empty blob → false", () => {
    expect(lineSumMismatch([])).toBe(false);
  });

  it("a NULL line amount is EXCLUDED from the sum (never coerced to 0, C-5)", () => {
    // Line 1 $440 present, line 2 named no amount; total $440 → the present sum matches.
    expect(lineSumMismatch([line(44000, 44000), line(null, 44000)])).toBe(false);
    // If the total were $640 (a real second line's amount) the null makes the sum fall short.
    expect(lineSumMismatch([line(44000, 64000), line(null, 64000)])).toBe(true);
  });
});

describe("readStatedTotalCents", () => {
  it("reads a positive integer statedTotalCents", () => {
    expect(readStatedTotalCents({ statedTotalCents: 44000 })).toBe(44000);
  });
  it("returns null when absent", () => {
    expect(readStatedTotalCents({ billNumber: "15828098" })).toBeNull();
  });
  it("rejects a non-positive / non-integer / non-number total (defensive)", () => {
    expect(readStatedTotalCents({ statedTotalCents: 0 })).toBeNull();
    expect(readStatedTotalCents({ statedTotalCents: -5 })).toBeNull();
    expect(readStatedTotalCents({ statedTotalCents: 440.5 })).toBeNull();
    expect(readStatedTotalCents({ statedTotalCents: "440" })).toBeNull();
  });
});
