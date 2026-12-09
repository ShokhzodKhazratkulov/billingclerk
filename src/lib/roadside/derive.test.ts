import { describe, expect, it } from "vitest";
import { MoneyError } from "@/lib/money";
import { INT32_MAX, deriveInspectionRollup, wouldOverflow } from "./derive";

/**
 * §8.12 — the C-2 authority. Falsified by deleting the
 * `if (!Number.isInteger(v.fineCents) || v.fineCents < 0) throw …` guard
 * (the 1.5 and -1 cases go red — F8: that guard runs BEFORE the addition, so
 * a `Math.round` edit could never reach the 1.5 case).
 */
describe("deriveInspectionRollup", () => {
  it("[] -> { outOfService: false, totalFineCents: 0 } (the create-time value)", () => {
    expect(deriveInspectionRollup([])).toEqual({ outOfService: false, totalFineCents: 0 });
  });

  it("sums integer cents by integer addition", () => {
    expect(
      deriveInspectionRollup([
        { outOfService: false, fineCents: 50000 },
        { outOfService: false, fineCents: 1250 },
        { outOfService: false, fineCents: 0 },
      ])
    ).toEqual({ outOfService: false, totalFineCents: 51250 });
  });

  it("any OOS violation flips the inspection to OOS", () => {
    expect(
      deriveInspectionRollup([
        { outOfService: false, fineCents: 0 },
        { outOfService: true, fineCents: 0 },
      ]).outOfService
    ).toBe(true);
  });

  it.each([[1.5], [-1], [Number.NaN], [null as never], ["50000" as never]])(
    "throws MoneyError on a non-integer / negative / garbage fineCents (%s) — never coerces (C-5)",
    (fineCents) => {
      expect(() => deriveInspectionRollup([{ outOfService: false, fineCents }])).toThrow(MoneyError);
    }
  );

  it("throws MoneyError past INT32_MAX (the corrupt-column backstop)", () => {
    expect(() =>
      deriveInspectionRollup([
        { outOfService: false, fineCents: INT32_MAX },
        { outOfService: false, fineCents: 1 },
      ])
    ).toThrow(MoneyError);
    expect(
      deriveInspectionRollup([{ outOfService: false, fineCents: INT32_MAX }]).totalFineCents
    ).toBe(INT32_MAX);
  });
});

describe("wouldOverflow (the writer's F6 pre-check)", () => {
  it("21 violations at the $1M cap fit; the 22nd crosses INT32_MAX", () => {
    const cap = 100_000_000;
    expect(wouldOverflow(21 * cap, 0, cap)).toBe(true);
    expect(wouldOverflow(20 * cap, 0, cap)).toBe(false);
    expect(21 * cap).toBeLessThanOrEqual(INT32_MAX);
    expect(22 * cap).toBeGreaterThan(INT32_MAX);
  });

  it("a replace that does not raise the total never overflows; one that crosses does", () => {
    const cap = 100_000_000;
    expect(wouldOverflow(21 * cap, cap, cap)).toBe(false); // no-op replace
    expect(wouldOverflow(21 * cap, 0, 1)).toBe(false); // 2,100,000,001 fits
    expect(wouldOverflow(21 * cap, 0, INT32_MAX - 21 * cap + 1)).toBe(true);
  });
});
