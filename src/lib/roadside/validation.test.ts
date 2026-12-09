import { describe, expect, it } from "vitest";
import {
  roadsideArchiveSchema,
  roadsideCertifySchema,
  roadsideInspectionCreateSchema,
  roadsideInspectionUpdateSchema,
  roadsideListQuerySchema,
  roadsideStatusActionSchema,
  roadsideViolationCreateSchema,
  roadsideViolationUpdateSchema,
} from "./validation";

/**
 * §8.12 — the wire boundary. Falsified by removing `.strict()` from the
 * create schema (the "outOfService is refused" case goes red: zod v4 STRIPS
 * unknown keys by default, so without .strict() the parse succeeds).
 */
const validHeader = { reportNumber: "TX-2026-000123", inspectionDate: "2026-08-30", level: 1, driverId: "drv_1" };

describe("roadsideInspectionCreateSchema", () => {
  it("accepts a minimal valid header and defaults every optional text to null (not undefined, not '')", () => {
    const parsed = roadsideInspectionCreateSchema.parse({ ...validHeader, city: "" });
    expect(parsed).toMatchObject({ ...validHeader, city: null, state: null, locationNote: null });
  });

  it.each(["outOfService", "totalFineCents", "status", "correctedAt", "certifiedByEmail", "certificationNote", "reportFileKey", "reportFilename", "archivedAt"])(
    "REFUSES the server-owned key %s (strict — never silently dropped, C-2/C-31)",
    (key) => {
      const result = roadsideInspectionCreateSchema.safeParse({ ...validHeader, [key]: key === "outOfService" ? false : 0 });
      expect(result.success).toBe(false);
    }
  );

  it("refuses level 0 and 9, accepts 1..8", () => {
    expect(roadsideInspectionCreateSchema.safeParse({ ...validHeader, level: 0 }).success).toBe(false);
    expect(roadsideInspectionCreateSchema.safeParse({ ...validHeader, level: 9 }).success).toBe(false);
    expect(roadsideInspectionCreateSchema.safeParse({ ...validHeader, level: 8 }).success).toBe(true);
  });

  it("driverId is required unless level 5 (vehicle-only)", () => {
    expect(roadsideInspectionCreateSchema.safeParse({ ...validHeader, driverId: null }).success).toBe(false);
    expect(roadsideInspectionCreateSchema.safeParse({ ...validHeader, driverId: undefined }).success).toBe(false);
    expect(roadsideInspectionCreateSchema.safeParse({ ...validHeader, level: 5, driverId: null }).success).toBe(true);
  });

  it("co-driver must differ from the driver", () => {
    expect(roadsideInspectionCreateSchema.safeParse({ ...validHeader, coDriverId: "drv_1" }).success).toBe(false);
    expect(roadsideInspectionCreateSchema.safeParse({ ...validHeader, coDriverId: "drv_2" }).success).toBe(true);
  });

  it("inspectionTime is HH:MM 24h or null; inspectionDate is a strict YYYY-MM-DD day", () => {
    expect(roadsideInspectionCreateSchema.safeParse({ ...validHeader, inspectionTime: "14:35" }).success).toBe(true);
    expect(roadsideInspectionCreateSchema.safeParse({ ...validHeader, inspectionTime: "2:35 PM" }).success).toBe(false);
    expect(roadsideInspectionCreateSchema.safeParse({ ...validHeader, inspectionDate: "2026-02-30" }).success).toBe(false);
    expect(roadsideInspectionCreateSchema.safeParse({ ...validHeader, inspectionDate: "08/30/2026" }).success).toBe(false);
  });
});

describe("roadsideInspectionUpdateSchema", () => {
  it("refuses an empty patch and any server-owned key, accepts a partial header", () => {
    expect(roadsideInspectionUpdateSchema.safeParse({}).success).toBe(false);
    expect(roadsideInspectionUpdateSchema.safeParse({ status: "Closed" }).success).toBe(false);
    expect(roadsideInspectionUpdateSchema.safeParse({ city: "Amarillo", totalFineCents: 0 }).success).toBe(false);
    expect(roadsideInspectionUpdateSchema.parse({ city: "Amarillo" })).toEqual({ city: "Amarillo" });
  });
});

describe("roadsideViolationCreateSchema / UpdateSchema", () => {
  const valid = { section: "393.75(a)(1)", description: "Tire tread depth", outOfService: true, unitType: "Truck", fineCents: 50000 };
  it("accepts integer cents and refuses every non-integer-cents shape (C-5)", () => {
    expect(roadsideViolationCreateSchema.safeParse(valid).success).toBe(true);
    for (const fineCents of ["$500.00", "500,00", "", "abc", null, 500.5, -1, 100_000_001]) {
      expect(roadsideViolationCreateSchema.safeParse({ ...valid, fineCents }).success, String(fineCents)).toBe(false);
    }
    expect(roadsideViolationCreateSchema.safeParse({ ...valid, fineCents: undefined }).success).toBe(false);
  });

  it("correctionNote needs correctedAt; unitType is the closed vocabulary; unknown keys 400", () => {
    expect(roadsideViolationCreateSchema.safeParse({ ...valid, correctionNote: "fixed" }).success).toBe(false);
    expect(roadsideViolationCreateSchema.safeParse({ ...valid, correctionNote: "fixed", correctedAt: "2026-09-01" }).success).toBe(true);
    expect(roadsideViolationCreateSchema.safeParse({ ...valid, unitType: "Car" }).success).toBe(false);
    expect(roadsideViolationCreateSchema.safeParse({ ...valid, totalFineCents: 0 }).success).toBe(false);
    expect(roadsideViolationUpdateSchema.safeParse({}).success).toBe(false);
    expect(roadsideViolationUpdateSchema.parse({ fineCents: 0 })).toEqual({ fineCents: 0 });
  });
});

describe("certify / status / archive / list schemas", () => {
  it("certify accepts an optional note only; status accepts close|reopen only (never certify)", () => {
    expect(roadsideCertifySchema.parse({})).toEqual({ certificationNote: null });
    expect(roadsideCertifySchema.safeParse({ status: "CorrectionCertified" }).success).toBe(false);
    expect(roadsideStatusActionSchema.parse({ action: "close" })).toEqual({ action: "close" });
    expect(roadsideStatusActionSchema.safeParse({ action: "certify" }).success).toBe(false);
    expect(roadsideArchiveSchema.safeParse({ archived: true, city: "x" }).success).toBe(false);
  });

  it("list query: from <= to, includeArchived coerces, take bounded, stray filters 400", () => {
    expect(roadsideListQuerySchema.parse({})).toEqual({ includeArchived: false, take: 50 });
    expect(roadsideListQuerySchema.parse({ includeArchived: "1", take: "20" })).toMatchObject({ includeArchived: true, take: 20 });
    expect(roadsideListQuerySchema.safeParse({ from: "2026-09-01", to: "2026-08-01" }).success).toBe(false);
    expect(roadsideListQuerySchema.safeParse({ from: "2026-08-01", to: "2026-09-01" }).success).toBe(true);
    expect(roadsideListQuerySchema.safeParse({ take: "101" }).success).toBe(false);
    expect(roadsideListQuerySchema.safeParse({ outOfService: "1" }).success).toBe(false);
  });
});
