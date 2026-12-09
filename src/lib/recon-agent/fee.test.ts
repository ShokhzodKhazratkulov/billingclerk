import { describe, it, expect } from "vitest";
import { feeCeilingCents, netExpectedCents, amountWithinFeeTolerance } from "./fee";

describe("feeCeilingCents — half-up, cents, mirrors qbo fee math", () => {
  it("computes round(gross × feePct/100) half-up", () => {
    // $1,000.00 gross, 6% → $60.00 = 6000 cents.
    expect(feeCeilingCents(100_000, 6)).toBe(6000);
    // A rounding case: 100050 × 6% = 6003.0 → 6003.
    expect(feeCeilingCents(100_050, 6)).toBe(6003);
    // Half-up boundary: 8333 × 6% = 499.98 → 500.
    expect(feeCeilingCents(8333, 6)).toBe(500);
  });

  it("is 0 for a non-factoring broker (null / 0 / negative fee)", () => {
    expect(feeCeilingCents(100_000, null)).toBe(0);
    expect(feeCeilingCents(100_000, 0)).toBe(0);
    expect(feeCeilingCents(100_000, -5)).toBe(0);
  });

  it("is 0 for a garbage / non-positive gross", () => {
    expect(feeCeilingCents(0, 6)).toBe(0);
    expect(feeCeilingCents(-100, 6)).toBe(0);
    expect(feeCeilingCents(NaN, 6)).toBe(0);
  });

  it("caps the fee at 100% (a >100% fee never makes net negative)", () => {
    expect(feeCeilingCents(100_000, 150)).toBe(100_000);
  });
});

describe("netExpectedCents — the lower bound of the acceptable band", () => {
  it("is gross − fee for a factor, gross exactly for a non-factor", () => {
    expect(netExpectedCents(100_000, 6)).toBe(94_000);
    expect(netExpectedCents(100_000, null)).toBe(100_000);
  });
});

describe("amountWithinFeeTolerance — the signal-3 band", () => {
  it("accepts an EXACT gross payment (fee-independent)", () => {
    expect(amountWithinFeeTolerance(100_000, 100_000, 6)).toBe(true);
    expect(amountWithinFeeTolerance(100_000, 100_000, null)).toBe(true);
  });

  it("accepts a within-fee short payment (RPM QuickPay 94%)", () => {
    // Paid $940 on a $1,000 gross at 6% → net floor 94000, observed 94000 → ok.
    expect(amountWithinFeeTolerance(94_000, 100_000, 6)).toBe(true);
    // Anywhere in [94000, 100000] is ok.
    expect(amountWithinFeeTolerance(97_000, 100_000, 6)).toBe(true);
  });

  it("rejects a payment SHORTER than net-of-fee (a genuine short-pay to escalate)", () => {
    // One cent below the fee floor.
    expect(amountWithinFeeTolerance(93_999, 100_000, 6)).toBe(false);
  });

  it("rejects an OVERPAY (over gross is not 'within tolerance')", () => {
    expect(amountWithinFeeTolerance(100_001, 100_000, 6)).toBe(false);
  });

  it("boundary cents: exactly at the fee floor passes, one cent under fails", () => {
    expect(amountWithinFeeTolerance(94_000, 100_000, 6)).toBe(true);
    expect(amountWithinFeeTolerance(93_999, 100_000, 6)).toBe(false);
  });

  it("non-factoring broker: only an exact gross passes", () => {
    expect(amountWithinFeeTolerance(100_000, 100_000, null)).toBe(true);
    expect(amountWithinFeeTolerance(99_999, 100_000, null)).toBe(false);
  });
});
