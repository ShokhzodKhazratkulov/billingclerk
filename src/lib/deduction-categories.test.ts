import { describe, it, expect } from "vitest";
import {
  DEDUCTION_CATEGORIES,
  isDeductionCategory,
} from "./deduction-categories";

describe("deduction-categories — the cost-center category authority (P2-3)", () => {
  it("exposes the six documented categories in order", () => {
    expect(DEDUCTION_CATEGORIES).toEqual([
      "Insurance",
      "ELD",
      "Parking",
      "TruckCharge",
      "Admin",
      "Other",
    ]);
  });

  it("isDeductionCategory accepts every listed category", () => {
    for (const c of DEDUCTION_CATEGORIES) {
      expect(isDeductionCategory(c)).toBe(true);
    }
  });

  it("isDeductionCategory rejects off-list / empty / non-string values", () => {
    expect(isDeductionCategory("insurance")).toBe(false); // case-sensitive
    expect(isDeductionCategory("Fuel")).toBe(false);
    expect(isDeductionCategory("")).toBe(false);
    expect(isDeductionCategory(null)).toBe(false);
    expect(isDeductionCategory(undefined)).toBe(false);
    expect(isDeductionCategory(42)).toBe(false);
    expect(isDeductionCategory({})).toBe(false);
  });
});
