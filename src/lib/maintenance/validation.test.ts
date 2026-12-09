import { describe, expect, it } from "vitest";
import {
  workOrderCreateSchema, workOrderLineCreateSchema, workOrderListQuerySchema, workOrderStatusSchema, workOrderUpdateSchema,
} from "./validation";

describe("work-order schemas (FLT-2′) — strict, derived fields refused", () => {
  const base = { truckId: "t1", openedOn: "2026-09-07", summary: "Brake job" };

  it("creates with exactly one unit", () => {
    expect(workOrderCreateSchema.safeParse(base).success).toBe(true);
    expect(workOrderCreateSchema.safeParse({ ...base, trailerId: "tr1" }).success).toBe(false);
    expect(workOrderCreateSchema.safeParse({ openedOn: "2026-09-07", summary: "x" }).success).toBe(false);
  });

  it("refuses status / totalCents / number / completedOn / voidedAt on create and update (C-2)", () => {
    for (const key of ["status", "totalCents", "number", "completedOn", "voidedAt", "createdByEmail"]) {
      expect(workOrderCreateSchema.safeParse({ ...base, [key]: "x" }).success, key).toBe(false);
      expect(workOrderUpdateSchema.safeParse({ [key]: "x" }).success, key).toBe(false);
    }
    expect(workOrderUpdateSchema.safeParse({}).success).toBe(false);
  });

  it("day fields are YYYY-MM-DD only; readings are bounded whole numbers", () => {
    expect(workOrderCreateSchema.safeParse({ ...base, openedOn: "09/07/2026" }).success).toBe(false);
    expect(workOrderCreateSchema.safeParse({ ...base, odometerAtOpen: 2_000_001 }).success).toBe(false);
    expect(workOrderCreateSchema.safeParse({ ...base, odometerAtOpen: 120_000.5 }).success).toBe(false);
    expect(workOrderCreateSchema.safeParse({ ...base, odometerAtOpen: null }).success).toBe(true);
  });

  it("lines: integer hundredths + integer cents; a dollar string is a 400 (C-5); unknown service refused", () => {
    expect(workOrderLineCreateSchema.safeParse({ kind: "Labor", description: "2h diag", quantityHundredths: 200, unitCents: 12500 }).success).toBe(true);
    expect(workOrderLineCreateSchema.safeParse({ kind: "Part", description: "Pads", unitCents: "125.00" }).success).toBe(false);
    expect(workOrderLineCreateSchema.safeParse({ kind: "Part", description: "Pads", quantityHundredths: 0 }).success).toBe(false);
    expect(workOrderLineCreateSchema.safeParse({ kind: "Part", description: "Pads", serviceKey: "brakes.pads-shoes" }).success).toBe(true);
    expect(workOrderLineCreateSchema.safeParse({ kind: "Part", description: "Pads", serviceKey: "brakes.nope" }).success).toBe(false);
    expect(workOrderLineCreateSchema.safeParse({ kind: "Tip", description: "x" }).success).toBe(false);
    const defaults = workOrderLineCreateSchema.parse({ kind: "Fee", description: "Shop supplies" });
    expect(defaults).toMatchObject({ quantityHundredths: 100, unitCents: 0 });
  });

  it("status actions: void needs a reason; closing readings belong to complete only", () => {
    expect(workOrderStatusSchema.safeParse({ action: "start" }).success).toBe(true);
    expect(workOrderStatusSchema.safeParse({ action: "void" }).success).toBe(false);
    expect(workOrderStatusSchema.safeParse({ action: "void", voidReason: "Duplicate" }).success).toBe(true);
    expect(workOrderStatusSchema.safeParse({ action: "start", odometerAtClose: 5 }).success).toBe(false);
    expect(workOrderStatusSchema.safeParse({ action: "complete", completedOn: "2026-09-08", odometerAtClose: 120500 }).success).toBe(true);
    expect(workOrderStatusSchema.safeParse({ action: "complete", voidReason: "x" }).success).toBe(false);
    expect(workOrderStatusSchema.safeParse({ action: "finish" }).success).toBe(false);
  });

  it("list query coerces take, bounds it, and reads includeVoided=1", () => {
    const q = workOrderListQuerySchema.parse({ take: "50", includeVoided: "1", status: "Open" });
    expect(q).toMatchObject({ take: 50, includeVoided: true, status: "Open" });
    expect(workOrderListQuerySchema.safeParse({ take: "500" }).success).toBe(false);
    expect(workOrderListQuerySchema.safeParse({ status: "Archived" }).success).toBe(false);
  });
});
