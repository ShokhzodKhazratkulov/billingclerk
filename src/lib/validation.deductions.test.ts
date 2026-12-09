/**
 * Phase S deduction-schema edge tests. These validate the trust-boundary zod
 * schemas directly (no HTTP): the money rules that keep a bad plan/recurring
 * out of money.ts — integer cents only, positive totals, and the zero-zero
 * recurring rejection.
 */
import { describe, it, expect } from "vitest";
import {
  deductionPlanCreateSchema,
  deductionPlanUpdateSchema,
  recurringDeductionCreateSchema,
  recurringDeductionUpdateSchema,
} from "./validation";

describe("deductionPlanCreateSchema", () => {
  it("accepts a valid plan", () => {
    const r = deductionPlanCreateSchema.safeParse({
      driverId: "d1",
      description: "Penalty",
      totalAmountCents: 83334,
      installments: 2,
    });
    expect(r.success).toBe(true);
  });

  it("rejects a float cents total", () => {
    const r = deductionPlanCreateSchema.safeParse({
      driverId: "d1",
      description: "Penalty",
      totalAmountCents: 833.34,
      installments: 2,
    });
    expect(r.success).toBe(false);
  });

  it("rejects a negative / zero total", () => {
    expect(
      deductionPlanCreateSchema.safeParse({ driverId: "d1", description: "x", totalAmountCents: -1, installments: 2 }).success
    ).toBe(false);
    expect(
      deductionPlanCreateSchema.safeParse({ driverId: "d1", description: "x", totalAmountCents: 0, installments: 2 }).success
    ).toBe(false);
  });

  it("rejects installments < 1 and non-integer installments", () => {
    expect(
      deductionPlanCreateSchema.safeParse({ driverId: "d1", description: "x", totalAmountCents: 100, installments: 0 }).success
    ).toBe(false);
    expect(
      deductionPlanCreateSchema.safeParse({ driverId: "d1", description: "x", totalAmountCents: 100, installments: 1.5 }).success
    ).toBe(false);
  });
});

describe("deductionPlanUpdateSchema", () => {
  it("accepts a cancel action", () => {
    expect(deductionPlanUpdateSchema.safeParse({ id: "p1", action: "cancel" }).success).toBe(true);
  });
  it("accepts a description edit", () => {
    expect(deductionPlanUpdateSchema.safeParse({ id: "p1", description: "new" }).success).toBe(true);
  });
  it("rejects an empty patch (no action, no description)", () => {
    expect(deductionPlanUpdateSchema.safeParse({ id: "p1" }).success).toBe(false);
  });
});

describe("recurringDeductionCreateSchema", () => {
  it("accepts flat-only, per-mile-only, and both", () => {
    expect(
      recurringDeductionCreateSchema.safeParse({ driverId: "d1", description: "ELD", flatCents: 5000, perMileCents: 0 }).success
    ).toBe(true);
    expect(
      recurringDeductionCreateSchema.safeParse({ driverId: "d1", description: "Fuel", flatCents: 0, perMileCents: 12 }).success
    ).toBe(true);
    expect(
      recurringDeductionCreateSchema.safeParse({ driverId: "d1", description: "Truck", flatCents: 5000, perMileCents: 12 }).success
    ).toBe(true);
  });

  it("rejects zero-zero (both components 0)", () => {
    expect(
      recurringDeductionCreateSchema.safeParse({ driverId: "d1", description: "x", flatCents: 0, perMileCents: 0 }).success
    ).toBe(false);
  });

  it("rejects negative and float cents", () => {
    expect(
      recurringDeductionCreateSchema.safeParse({ driverId: "d1", description: "x", flatCents: -1, perMileCents: 0 }).success
    ).toBe(false);
    expect(
      recurringDeductionCreateSchema.safeParse({ driverId: "d1", description: "x", flatCents: 50.5, perMileCents: 0 }).success
    ).toBe(false);
  });

  // P2-3: category is optional but pinned to the DEDUCTION_CATEGORIES enum.
  it("accepts a valid category, omission, and explicit null", () => {
    expect(
      recurringDeductionCreateSchema.safeParse({ driverId: "d1", description: "ELD", flatCents: 5000, perMileCents: 0, category: "ELD" }).success
    ).toBe(true);
    // omitted (uncategorized)
    expect(
      recurringDeductionCreateSchema.safeParse({ driverId: "d1", description: "ELD", flatCents: 5000, perMileCents: 0 }).success
    ).toBe(true);
    // explicit null (uncategorized)
    expect(
      recurringDeductionCreateSchema.safeParse({ driverId: "d1", description: "ELD", flatCents: 5000, perMileCents: 0, category: null }).success
    ).toBe(true);
  });

  it("rejects a garbage category not on the enum", () => {
    expect(
      recurringDeductionCreateSchema.safeParse({ driverId: "d1", description: "x", flatCents: 5000, perMileCents: 0, category: "Fuel" }).success
    ).toBe(false);
    expect(
      recurringDeductionCreateSchema.safeParse({ driverId: "d1", description: "x", flatCents: 5000, perMileCents: 0, category: "insurance" }).success
    ).toBe(false);
  });
});

describe("recurringDeductionUpdateSchema", () => {
  it("accepts a lone active toggle", () => {
    expect(recurringDeductionUpdateSchema.safeParse({ id: "r1", active: false }).success).toBe(true);
  });
  it("accepts a lone single-field money edit", () => {
    expect(recurringDeductionUpdateSchema.safeParse({ id: "r1", flatCents: 6000 }).success).toBe(true);
  });
  it("rejects an empty patch", () => {
    expect(recurringDeductionUpdateSchema.safeParse({ id: "r1" }).success).toBe(false);
  });
  it("rejects setting BOTH money fields to zero", () => {
    expect(
      recurringDeductionUpdateSchema.safeParse({ id: "r1", flatCents: 0, perMileCents: 0 }).success
    ).toBe(false);
  });

  // P2-3: a lone category edit is a valid patch; null clears it; garbage rejected.
  it("accepts a lone category edit and a null-clear", () => {
    expect(recurringDeductionUpdateSchema.safeParse({ id: "r1", category: "Admin" }).success).toBe(true);
    expect(recurringDeductionUpdateSchema.safeParse({ id: "r1", category: null }).success).toBe(true);
  });
  it("rejects a garbage category on update", () => {
    expect(recurringDeductionUpdateSchema.safeParse({ id: "r1", category: "Nope" }).success).toBe(false);
  });
});
