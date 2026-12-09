import { describe, expect, it } from "vitest";
import { MoneyError, toCents, toCentsStrict, toNonnegativeCents } from "./money";

describe("decimal dollar rounding", () => {
  it.each([
    ["1.005", 101], ["10.075", 1008], ["1.015", 102],
    ["0.004999999999999999999", 0], ["0.005", 1],
    ["99.995", 10000], ["90071992547409.91", Number.MAX_SAFE_INTEGER],
    ["90071992547409.914", Number.MAX_SAFE_INTEGER],
  ])("rounds %s from decimal digits", (input, expected) => {
    expect(toCents(input)).toBe(expected);
    expect(toNonnegativeCents(input)).toBe(expected);
    if (expected > 0) expect(toCentsStrict(input)).toBe(expected);
  });

  it.each([1.005, 10.075, 1.015, 99.995])("handles numeric input %s", (input) => {
    expect(toCents(input)).toBe(toCents(String(input)));
  });

  it.each(["90071992547409.915", "90071992547409.92", "9999999999999999", "9".repeat(400), 1e308])(
    "rejects unsafe strict/nonnegative input %s", (input) => {
      expect(() => toCentsStrict(input)).toThrow(MoneyError);
      expect(() => toNonnegativeCents(input)).toThrow(MoneyError);
    },
  );

  it("preserves lenient prefixes, exponents, signed ties and negative zero", () => {
    expect(toCents("12-15-2026")).toBe(1200);
    expect(toCents("1200 USD / 2 cars")).toBe(120000);
    expect(toCents("1e3")).toBe(100000);
    expect(toCents("1.e3")).toBe(100000);
    expect(toCents(-0)).toBe(-0);
    expect(toCents("1.005e0rest")).toBe(101);
    expect(toCents("-12.345")).toBe(-1234);
    expect(toCents("-12.3450001")).toBe(-1235);
    expect(toCents("-0.005")).toBe(-0);
    expect(toCents("-0.0050001")).toBe(-1);
    expect(toCents("0e99999999999")).toBe(0);
    expect(toCents("1e-99999999999")).toBe(0);
    expect(toCents(1e-7)).toBe(0);
  });

  it("keeps absence, zero and malformed input contracts distinct", () => {
    expect(toCentsStrict(null)).toBe(0);
    expect(() => toCentsStrict("0")).toThrow(MoneyError);
    expect(() => toCentsStrict("1e3")).toThrow(MoneyError);
    expect(toNonnegativeCents("0")).toBe(0);
    expect(() => toNonnegativeCents("")).toThrow(MoneyError);
    expect(() => toNonnegativeCents("bad")).toThrow(MoneyError);
    expect(toCents("bad")).toBe(0);
  });

  it("matches an independent integer oracle for 20,000 signed mill values", () => {
    for (let mills = -10000; mills < 10000; mills++) {
      const magnitude = Math.abs(mills);
      const input = `${mills < 0 ? "-" : ""}${Math.floor(magnitude / 1000)}.${String(magnitude % 1000).padStart(3, "0")}`;
      const expected = Math.floor((mills + 5) / 10);
      expect(toCents(input) || 0).toBe(expected || 0);
    }
  });
});
