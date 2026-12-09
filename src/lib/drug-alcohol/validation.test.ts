import { describe, expect, it } from "vitest";
import { daEnrollSchema, daMembershipUpdateSchema, daTestCreateSchema, daTestListQuerySchema, daTestUpdateSchema, daVoidSchema } from "./validation";

const base = { driverId: "d1", testType: "Random", orderedOn: "2026-09-01" };

describe("drug & alcohol schemas — strict, Pending ⇔ no result date", () => {
  it("tells the operator to select a driver when the required choice is blank", () => {
    const result = daTestCreateSchema.safeParse({ ...base, driverId: "" });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.message).toBe("Select a driver.");
  });
  it("defaults: substance Both, result Pending, empty text → null", () => {
    expect(daTestCreateSchema.parse({ ...base, ccfNumber: "" })).toMatchObject({ substance: "Both", result: "Pending", ccfNumber: null, notes: null });
  });
  it("a result needs a date; a pending test must not carry one; dates in order", () => {
    expect(daTestCreateSchema.safeParse({ ...base, result: "Negative" }).success).toBe(false);
    expect(daTestCreateSchema.safeParse({ ...base, result: "Pending", resultOn: "2026-09-02" }).success).toBe(false);
    expect(daTestCreateSchema.safeParse({ ...base, result: "Negative", resultOn: "2026-09-02" }).success).toBe(true);
    expect(daTestCreateSchema.safeParse({ ...base, collectedOn: "2026-08-31" }).success).toBe(false);
    expect(daTestCreateSchema.safeParse({ ...base, collectedOn: "2026-09-02", result: "Negative", resultOn: "2026-09-01" }).success).toBe(false);
  });
  it("refuses unknown vocabulary and the server-owned keys (C-2)", () => {
    expect(daTestCreateSchema.safeParse({ ...base, testType: "Hair" }).success).toBe(false);
    expect(daTestCreateSchema.safeParse({ ...base, result: "Pass" }).success).toBe(false);
    for (const k of ["voidedAt", "voidReason", "createdByEmail", "orgId"]) expect(daTestCreateSchema.safeParse({ ...base, [k]: "x" }).success).toBe(false);
    expect(daTestCreateSchema.safeParse({ ...base, orderedOn: "09/01/2026" }).success).toBe(false);
  });
  it("update is partial but never empty; void needs a reason", () => {
    expect(daTestUpdateSchema.safeParse({}).success).toBe(false);
    expect(daTestUpdateSchema.safeParse({ result: "Negative", resultOn: "2026-09-03" }).success).toBe(true);
    expect(daVoidSchema.safeParse({ reason: "" }).success).toBe(false);
    expect(daVoidSchema.safeParse({ reason: "Wrong driver" }).success).toBe(true);
  });
  it("list query coerces the flags", () => {
    expect(daTestListQuerySchema.parse({ includeVoided: "1", result: "Positive" })).toMatchObject({ includeVoided: true, result: "Positive", take: 200 });
    expect(daTestListQuerySchema.safeParse({ take: "0" }).success).toBe(false);
  });
  it("pool: enrol needs a consortium; update may remove with a reason or re-open", () => {
    expect(daEnrollSchema.safeParse({ driverId: "d1", consortiumName: " ", enrolledOn: "2026-01-01" }).success).toBe(false);
    expect(daEnrollSchema.parse({ driverId: "d1", consortiumName: " DISA ", enrolledOn: "2026-01-01" }).consortiumName).toBe("DISA");
    expect(daMembershipUpdateSchema.parse({ removedOn: "2026-06-01", removalReason: "Left" })).toEqual({ removedOn: "2026-06-01", removalReason: "Left" });
    expect(daMembershipUpdateSchema.parse({ removedOn: null })).toEqual({ removedOn: null });
    expect(daMembershipUpdateSchema.safeParse({}).success).toBe(false);
  });
});
