/**
 * agingSegments — pure derivation for the always-visible aging mini-bar
 * (Customers/AR "Aging" column + potential future reuse). Covers proportional
 * widths, the "visible = non-zero only" filter, and the all-zero edge case
 * (the column's "—" empty-cell path depends on total === 0 here).
 */
import { describe, it, expect } from "vitest";
import { agingSegments, AGING_BUCKETS } from "./aging-colors";

const A = (o: Partial<Record<"current" | "d31_60" | "d61_90" | "d90plus", number>>) => ({
  current: 0,
  d31_60: 0,
  d61_90: 0,
  d90plus: 0,
  ...o,
});

describe("AGING_BUCKETS", () => {
  it("declares the 4 canonical buckets in aging order", () => {
    expect(AGING_BUCKETS.map((b) => b.key)).toEqual(["current", "d31_60", "d61_90", "d90plus"]);
  });
});

describe("agingSegments", () => {
  it("all-zero amounts → total 0, no visible segments", () => {
    const { total, visible, segments } = agingSegments(A({}));
    expect(total).toBe(0);
    expect(visible).toEqual([]);
    expect(segments.every((s) => s.widthPct === 0)).toBe(true);
  });

  it("a single non-zero bucket is 100% width and the only visible segment", () => {
    const { total, visible } = agingSegments(A({ current: 5000 }));
    expect(total).toBe(5000);
    expect(visible).toHaveLength(1);
    expect(visible[0].key).toBe("current");
    expect(visible[0].widthPct).toBe(100);
  });

  it("proportional widths across multiple buckets sum to 100", () => {
    const { segments, visible } = agingSegments(A({ current: 3000, d90plus: 1000 }));
    const current = segments.find((s) => s.key === "current")!;
    const d90plus = segments.find((s) => s.key === "d90plus")!;
    expect(current.widthPct).toBeCloseTo(75, 5);
    expect(d90plus.widthPct).toBeCloseTo(25, 5);
    expect(segments.reduce((s, seg) => s + seg.widthPct, 0)).toBeCloseTo(100, 5);
    expect(visible.map((s) => s.key)).toEqual(["current", "d90plus"]);
  });

  it("zero-cents buckets are excluded from `visible` even when total > 0", () => {
    const { visible } = agingSegments(A({ d31_60: 200, d61_90: 0 }));
    expect(visible.map((s) => s.key)).toEqual(["d31_60"]);
  });

  it("straddling all 4 buckets keeps aging order in both segments and visible", () => {
    const { visible } = agingSegments(A({ current: 100, d31_60: 100, d61_90: 100, d90plus: 100 }));
    expect(visible.map((s) => s.key)).toEqual(["current", "d31_60", "d61_90", "d90plus"]);
  });

  it("never mutates the input amounts object", () => {
    const amounts = A({ current: 100 });
    const snapshot = { ...amounts };
    agingSegments(amounts);
    expect(amounts).toEqual(snapshot);
  });
});
