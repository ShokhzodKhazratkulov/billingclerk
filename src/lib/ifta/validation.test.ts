import { describe, expect, it } from "vitest";
import { iftaEntryDeleteSchema, iftaEntryUpsertSchema, iftaQuarterQuerySchema } from "./validation";
import { MAX_QUARTER_MILES } from "./vocabulary";

describe("ifta schemas — strict, whole miles, quarter keys", () => {
  const base = { truckId: "t1", quarter: "2026-Q3", jurisdiction: "tx", totalMiles: 12345 };
  it("upper-cases the jurisdiction and blanks the source", () => {
    expect(iftaEntryUpsertSchema.parse(base)).toEqual({ ...base, jurisdiction: "TX", source: null });
    expect(iftaEntryUpsertSchema.parse({ ...base, source: "  " }).source).toBeNull();
    expect(iftaEntryUpsertSchema.parse({ ...base, source: " ELD Q3 " }).source).toBe("ELD Q3");
    expect(iftaEntryUpsertSchema.parse({ ...base, totalMiles: 0 }).totalMiles).toBe(0);
  });
  it("refuses fractional or oversized miles, an unknown jurisdiction, a malformed quarter, extra keys", () => {
    expect(iftaEntryUpsertSchema.safeParse({ ...base, totalMiles: 12.5 }).success).toBe(false);
    expect(iftaEntryUpsertSchema.safeParse({ ...base, totalMiles: -1 }).success).toBe(false);
    expect(iftaEntryUpsertSchema.safeParse({ ...base, totalMiles: MAX_QUARTER_MILES + 1 }).success).toBe(false);
    expect(iftaEntryUpsertSchema.safeParse({ ...base, totalMiles: "123" }).success).toBe(false);
    expect(iftaEntryUpsertSchema.safeParse({ ...base, jurisdiction: "XX" }).success).toBe(false);
    for (const q of ["2026-Q5", "2026-q3", "2026Q3", "26-Q3", "2026-Q3 "]) expect(iftaEntryUpsertSchema.safeParse({ ...base, quarter: q }).success, q).toBe(false);
    expect(iftaEntryUpsertSchema.safeParse({ ...base, createdByEmail: "x" }).success).toBe(false);
    expect(iftaEntryUpsertSchema.safeParse({ ...base, source: "x".repeat(201) }).success).toBe(false);
  });
  it("query and delete shapes", () => {
    expect(iftaQuarterQuerySchema.parse({ quarter: "2025-Q4" })).toEqual({ quarter: "2025-Q4" });
    expect(iftaQuarterQuerySchema.safeParse({}).success).toBe(false);
    expect(iftaQuarterQuerySchema.safeParse({ quarter: "2025-Q4", truckId: "t" }).success).toBe(false);
    expect(iftaEntryDeleteSchema.safeParse({ id: "" }).success).toBe(false);
    expect(iftaEntryDeleteSchema.safeParse({ id: "e1" }).success).toBe(true);
  });
});
