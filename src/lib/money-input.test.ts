import { describe, expect, it } from "vitest";
import { MoneyError, toNonnegativeCents } from "./money";

describe("human-entered nonnegative money", () => {
  it.each([0, "0", "0.00", "$0.00"])("preserves an explicit zero: %s", (value) => {
    expect(toNonnegativeCents(value)).toBe(0);
  });
  it("uses canonical cents rounding for positive amounts", () => {
    expect(toNonnegativeCents("$1,234.565")).toBe(123457);
  });
  it.each(["", " ", "no money", "12USD", "1,2,3", "-1", -1, Infinity, NaN, "9".repeat(400)])("rejects absent or invalid values: %s", (value) => {
    expect(() => toNonnegativeCents(value)).toThrow(MoneyError);
  });
});
