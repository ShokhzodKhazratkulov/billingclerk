import { describe, expect, it } from "vitest";
import {
  milesInputValue,
  moneyCentsInput,
  optionalNumberInput,
  TRIP_METERS_PER_MILE,
} from "./opportunity-watch-form";

describe("Auto-find form adapters (D-2026-0823-12)", () => {
  it("rejects malformed present money instead of silently turning it into zero", () => {
    expect(Number.isNaN(moneyCentsInput("12.3x", false))).toBe(true);
    expect(Number.isNaN(moneyCentsInput("$1,2x", true))).toBe(true);
  });

  it("keeps an optional blank money field unknown", () => {
    expect(moneyCentsInput("", true)).toBeNull();
    expect(moneyCentsInput("   ", true)).toBeNull();
    expect(optionalNumberInput("")).toBeNull();
  });

  it("passes a 1,000-mile default to number inputs as a plain number", () => {
    const value = milesInputValue(TRIP_METERS_PER_MILE * 1_000);
    expect(value).toBe(1_000);
    expect(typeof value).toBe("number");
    expect(String(value)).toBe("1000");
  });
});
