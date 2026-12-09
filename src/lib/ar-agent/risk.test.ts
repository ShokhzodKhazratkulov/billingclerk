import { describe, it, expect } from "vitest";
import {
  computeBrokerRisk,
  median,
  percentile,
  MIN_HISTORY,
  type PaidInvoiceRow,
  type OpenInvoiceRow,
} from "./risk";

/**
 * risk.ts golden fixtures — synthetic broker histories. Pins the four archetypes
 * the ladder reasons over (early payer, chronic-late, short-payer, n=1 lowConfidence)
 * plus the C-5 invariant: a NULL paidAmountCents is EXCLUDED from the short-pay rate,
 * never coerced to 0.
 */

/** Build a paid row from due/paid day-strings + amounts (integer cents). */
function paid(customerId: string, dueDate: string, paidDate: string, paidAmountCents: number | null, grossRate: number): PaidInvoiceRow {
  return { customerId, dueDate, paidDate, paidAmountCents, grossRate };
}

describe("median", () => {
  it("returns null for empty", () => expect(median([])).toBeNull());
  it("odd length → middle", () => expect(median([3, 1, 2])).toBe(2));
  it("even length → average of the two middle", () => expect(median([1, 2, 3, 4])).toBe(2.5));
  it("handles negatives (early payers)", () => expect(median([-5, -1, -3])).toBe(-3));
});

describe("percentile", () => {
  it("returns null for empty", () => expect(percentile([], 0.9)).toBeNull());
  it("p90 of 1..10 by nearest-rank is the 9th value", () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9);
  });
  it("p90 of a single value is that value", () => expect(percentile([42], 0.9)).toBe(42));
});

describe("computeBrokerRisk — archetypes", () => {
  it("EARLY payer: negative median days-late, not low-confidence with enough history", () => {
    const rows: PaidInvoiceRow[] = [
      paid("early", "2026-01-10", "2026-01-08", 100000, 100000), // -2
      paid("early", "2026-02-10", "2026-02-07", 100000, 100000), // -3
      paid("early", "2026-03-10", "2026-03-09", 100000, 100000), // -1
      paid("early", "2026-04-10", "2026-04-06", 100000, 100000), // -4
    ];
    const r = computeBrokerRisk(rows, [])!.get("early")!;
    expect(r.paidCount).toBe(4);
    expect(r.medianDaysLate).toBeLessThan(0);
    expect(r.lowConfidence).toBe(false);
    expect(r.shortPayRate).toBe(0);
  });

  it("CHRONIC-LATE payer: positive median ~30, p90 tail higher", () => {
    const rows: PaidInvoiceRow[] = [
      paid("late", "2026-01-01", "2026-01-31", 100000, 100000), // +30
      paid("late", "2026-02-01", "2026-03-05", 100000, 100000), // +32
      paid("late", "2026-03-01", "2026-03-29", 100000, 100000), // +28
      paid("late", "2026-04-01", "2026-05-31", 100000, 100000), // +60 (tail)
    ];
    const r = computeBrokerRisk(rows, [])!.get("late")!;
    expect(r.medianDaysLate).toBeGreaterThan(25);
    expect(r.p90DaysLate!).toBeGreaterThanOrEqual(r.medianDaysLate!);
    expect(r.lowConfidence).toBe(false);
  });

  it("SHORT-payer: shortPayRate reflects paidAmountCents < grossRate over known rows", () => {
    const rows: PaidInvoiceRow[] = [
      paid("short", "2026-01-10", "2026-01-12", 90000, 100000), // short (fee)
      paid("short", "2026-02-10", "2026-02-12", 100000, 100000), // full
      paid("short", "2026-03-10", "2026-03-12", 95000, 100000), // short
      paid("short", "2026-04-10", "2026-04-12", 100000, 100000), // full
    ];
    const r = computeBrokerRisk(rows, [])!.get("short")!;
    expect(r.knownAmountCount).toBe(4);
    expect(r.shortPayRate).toBe(0.5); // 2 of 4
  });

  it("n=1 broker is lowConfidence (below MIN_HISTORY)", () => {
    const rows: PaidInvoiceRow[] = [paid("thin", "2026-01-10", "2026-01-15", 100000, 100000)];
    const r = computeBrokerRisk(rows, [])!.get("thin")!;
    expect(r.paidCount).toBe(1);
    expect(r.paidCount).toBeLessThan(MIN_HISTORY);
    expect(r.lowConfidence).toBe(true);
  });
});

describe("computeBrokerRisk — C-5 NULL paidAmountCents pin", () => {
  it("EXCLUDES NULL-amount rows from the short-pay denominator (never treats NULL as 0)", () => {
    const rows: PaidInvoiceRow[] = [
      paid("nulls", "2026-01-10", "2026-01-12", null, 100000), // unknown — excluded
      paid("nulls", "2026-02-10", "2026-02-12", null, 100000), // unknown — excluded
      paid("nulls", "2026-03-10", "2026-03-12", 100000, 100000), // known, full
    ];
    const r = computeBrokerRisk(rows, [])!.get("nulls")!;
    // Only ONE known-amount row, and it was full → shortPayRate 0, NOT 2/3.
    expect(r.knownAmountCount).toBe(1);
    expect(r.shortPayRate).toBe(0);
    // But the days-late sample still counts all 3 (dates are present).
    expect(r.paidCount).toBe(3);
  });

  it("all NULL amounts → shortPayRate is null (no known-amount rows), never 0-by-coercion", () => {
    const rows: PaidInvoiceRow[] = [
      paid("allnull", "2026-01-10", "2026-01-12", null, 100000),
      paid("allnull", "2026-02-10", "2026-02-12", null, 100000),
    ];
    const r = computeBrokerRisk(rows, [])!.get("allnull")!;
    expect(r.knownAmountCount).toBe(0);
    expect(r.shortPayRate).toBeNull();
  });

  it("a stored 0 IS a known amount and counts as a short-pay against positive gross", () => {
    const rows: PaidInvoiceRow[] = [paid("zero", "2026-01-10", "2026-01-12", 0, 100000)];
    const r = computeBrokerRisk(rows, [])!.get("zero")!;
    expect(r.knownAmountCount).toBe(1);
    expect(r.shortPayRate).toBe(1); // 0 < 100000 → short
  });
});

describe("computeBrokerRisk — open exposure", () => {
  it("sums billed cents on open invoices per broker", () => {
    const open: OpenInvoiceRow[] = [
      { customerId: "b", grossRate: 100000 },
      { customerId: "b", grossRate: 50000 },
      { customerId: "c", grossRate: 25000 },
    ];
    const map = computeBrokerRisk([], open);
    expect(map.get("b")!.openExposureCents).toBe(150000);
    expect(map.get("c")!.openExposureCents).toBe(25000);
  });

  it("a broker present ONLY in open invoices still gets a profile (paidCount 0, lowConfidence)", () => {
    const map = computeBrokerRisk([], [{ customerId: "newbie", grossRate: 100000 }]);
    const r = map.get("newbie")!;
    expect(r.paidCount).toBe(0);
    expect(r.lowConfidence).toBe(true);
    expect(r.medianDaysLate).toBeNull();
    expect(r.openExposureCents).toBe(100000);
  });
});
