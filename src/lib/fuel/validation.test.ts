import { describe, expect, it } from "vitest";
import { fuelCreateSchema, fuelImportSchema, fuelListQuerySchema, fuelUpdateSchema } from "./validation";

describe("fuel schemas — strict, integer thousandths + cents", () => {
  const base = { truckId: "t1", purchasedOn: "2026-09-01", jurisdiction: "tx", gallonsThousandths: 123456, totalCents: 41287 };
  it("creates with defaults and upper-cases the jurisdiction", () => {
    const parsed = fuelCreateSchema.parse(base);
    expect(parsed).toMatchObject({ jurisdiction: "TX", productType: "Diesel", vendorName: null });
    expect(parsed.chargeback).toBeUndefined(); // omitted → write.ts applies the driver's fuelChargebackDefault
    expect(parsed.driverId).toBeUndefined(); // absent stays absent; write.ts coalesces to null
  });
  it("refuses a dollar string, zero gallons, an unknown jurisdiction and the derived/provenance keys (C-2/C-5)", () => {
    expect(fuelCreateSchema.safeParse({ ...base, totalCents: "412.87" }).success).toBe(false);
    expect(fuelCreateSchema.safeParse({ ...base, gallonsThousandths: 0 }).success).toBe(false);
    expect(fuelCreateSchema.safeParse({ ...base, jurisdiction: "XX" }).success).toBe(false);
    for (const key of ["source", "importFingerprint", "voidedAt", "chargebackLineId"]) {
      expect(fuelCreateSchema.safeParse({ ...base, [key]: "x" }).success, key).toBe(false);
    }
    expect(fuelUpdateSchema.safeParse({}).success).toBe(false);
    expect(fuelUpdateSchema.safeParse({ chargeback: true }).success).toBe(true);
  });
  it("list query bounds take, reads includeVoided, upper-cases the jurisdiction filter", () => {
    expect(fuelListQuerySchema.parse({ jurisdiction: "nm", includeVoided: "1" })).toMatchObject({ jurisdiction: "NM", includeVoided: true, take: 200 });
    expect(fuelListQuerySchema.safeParse({ take: "501" }).success).toBe(false);
  });
  it("import: rows carry their own row number, a positive total, a unit number; file name bounded", () => {
    const row = { rowNumber: 2, purchasedOn: "2026-09-01", gallonsThousandths: 123456, totalCents: 41287, jurisdiction: "TX", unitNumber: "101", productType: "Diesel" };
    expect(fuelImportSchema.safeParse({ fileName: "wex.csv", dateFormat: "MM/DD/YYYY", rows: [row] }).success).toBe(true);
    expect(fuelImportSchema.safeParse({ fileName: "wex.csv", dateFormat: "MM/DD/YYYY", rows: [{ ...row, totalCents: 0 }] }).success).toBe(false);
    expect(fuelImportSchema.safeParse({ fileName: "wex.csv", dateFormat: "MM/DD/YYYY", rows: [] }).success).toBe(false);
    expect(fuelImportSchema.safeParse({ fileName: "wex.csv", dateFormat: "DD-MM", rows: [row] }).success).toBe(false);
  });
});
