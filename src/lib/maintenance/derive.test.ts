import { describe, expect, it } from "vitest";
import { MoneyError } from "@/lib/money";
import { INT32_MAX, deriveWorkOrderTotal, formatQuantity, lineCents, wouldOverflow } from "./derive";

describe("work-order money derivation (C-5: integer cents, half-up, throws on garbage)", () => {
  it("line cents = hundredths × unitCents ÷ 100, rounded half-up through money.ts", () => {
    expect(lineCents({ quantityHundredths: 100, unitCents: 12500 })).toBe(12500);
    expect(lineCents({ quantityHundredths: 150, unitCents: 12500 })).toBe(18750);
    // 1.33 × $0.05 = 6.65¢ → 7¢ (half-up), never a float total
    expect(lineCents({ quantityHundredths: 133, unitCents: 5 })).toBe(7);
    expect(lineCents({ quantityHundredths: 3, unitCents: 1 })).toBe(0);
  });
  it("total is the integer sum of rounded lines", () => {
    expect(deriveWorkOrderTotal([
      { quantityHundredths: 200, unitCents: 12500 },
      { quantityHundredths: 100, unitCents: 4599 },
      { quantityHundredths: 133, unitCents: 5 },
    ])).toBe(25000 + 4599 + 7);
    expect(deriveWorkOrderTotal([])).toBe(0);
  });
  it("throws MoneyError on a non-integer or negative input instead of coercing", () => {
    expect(() => lineCents({ quantityHundredths: 1.5, unitCents: 100 })).toThrow(MoneyError);
    expect(() => lineCents({ quantityHundredths: 100, unitCents: -1 })).toThrow(MoneyError);
    expect(() => deriveWorkOrderTotal([{ quantityHundredths: 100, unitCents: Number.NaN }])).toThrow(MoneyError);
  });
  it("overflow: the pre-check and the derivation agree on the INTEGER column", () => {
    expect(wouldOverflow(INT32_MAX - 10, 0, 11)).toBe(true);
    expect(wouldOverflow(INT32_MAX - 10, 5, 16)).toBe(true);
    expect(wouldOverflow(INT32_MAX - 10, 5, 15)).toBe(false);
    expect(() => deriveWorkOrderTotal([{ quantityHundredths: 100, unitCents: INT32_MAX }, { quantityHundredths: 100, unitCents: 1 }])).toThrow(MoneyError);
  });
  it("formats hundredths for display", () => {
    expect(formatQuantity(100)).toBe("1");
    expect(formatQuantity(150)).toBe("1.50");
    expect(formatQuantity(5)).toBe("0.05");
  });
});
