import { describe, expect, it } from "vitest";
import { trailerPatchSchema, truckPatchSchema, unitArchiveSchema, unitPatchSchemaFor, isFleetUnitKind } from "./validation";

describe("fleet patch schemas (FLT-9) — strict, partial, tombstone refused", () => {
  it("accepts a partial truck patch and keeps status optional (no reset to Active)", () => {
    const parsed = truckPatchSchema.safeParse({ make: "Peterbilt", odometer: 120_000 });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toEqual({ make: "Peterbilt", odometer: 120_000 });
  });

  it("refuses an empty patch", () => {
    expect(truckPatchSchema.safeParse({}).success).toBe(false);
    expect(trailerPatchSchema.safeParse({}).success).toBe(false);
  });

  it("refuses archivedAt and any unknown key on both kinds (C-2: the tombstone has its own route)", () => {
    expect(truckPatchSchema.safeParse({ archivedAt: null }).success).toBe(false);
    expect(trailerPatchSchema.safeParse({ archivedAt: "2026-09-07T00:00:00Z", make: "Cottrell" }).success).toBe(false);
    expect(truckPatchSchema.safeParse({ nominalVehicleCapacity: 9 }).success).toBe(false);
  });

  it("keeps the DB-CHECK mirrors from fleet-vocabulary: plate state is exactly 2, capacity 1..20, year bounded", () => {
    expect(truckPatchSchema.safeParse({ plateState: "TEX" }).success).toBe(false);
    expect(trailerPatchSchema.safeParse({ nominalVehicleCapacity: 21 }).success).toBe(false);
    expect(trailerPatchSchema.safeParse({ nominalVehicleCapacity: 9 }).success).toBe(true);
    expect(truckPatchSchema.safeParse({ year: 20255 }).success).toBe(false);
  });

  it("lets an optional field be cleared with null", () => {
    const parsed = truckPatchSchema.safeParse({ vin: null, odometer: null });
    expect(parsed.success).toBe(true);
  });

  it("refuses a dollar-string / wrong-type status", () => {
    expect(truckPatchSchema.safeParse({ status: "Archived" }).success).toBe(false);
    expect(trailerPatchSchema.safeParse({ status: "Retired" }).success).toBe(false);
  });

  it("archive body is exactly { archived: boolean }", () => {
    expect(unitArchiveSchema.safeParse({ archived: true }).success).toBe(true);
    expect(unitArchiveSchema.safeParse({ archived: "yes" }).success).toBe(false);
    expect(unitArchiveSchema.safeParse({ archived: true, reason: "x" }).success).toBe(false);
  });

  it("resolves the kind's schema and refuses an unknown kind segment", () => {
    expect(unitPatchSchemaFor("truck")).toBe(truckPatchSchema);
    expect(unitPatchSchemaFor("trailer")).toBe(trailerPatchSchema);
    expect(isFleetUnitKind("truck")).toBe(true);
    expect(isFleetUnitKind("bus")).toBe(false);
  });
});
