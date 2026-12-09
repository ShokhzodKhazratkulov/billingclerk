import { describe, expect, it } from "vitest";
import { policyCancelSchema, policyCreateSchema, policyListQuerySchema, policyUpdateSchema } from "./validation";
import { MAX_INSURANCE_CENTS } from "./vocabulary";

const base = { coverageKind: "AutoLiability", insurerName: "Progressive", policyNumber: "CA-1", limitCents: 100000000, effectiveOn: "2026-01-01", expiresOn: "2027-01-01" };

describe("insurance schemas — integer cents, strict keys, term order", () => {
  it("defaults and trims; holders default to []", () => {
    expect(policyCreateSchema.parse({ ...base, agentName: "" })).toMatchObject({ certificateHolders: [], agentName: null, deductibleCents: null, premiumCents: null });
  });
  it("refuses a dollar string, a float, a negative and an over-cap amount (C-5)", () => {
    for (const bad of ["1000000.00", 12.5, -1, MAX_INSURANCE_CENTS + 1]) expect(policyCreateSchema.safeParse({ ...base, limitCents: bad }).success, String(bad)).toBe(false);
    expect(policyCreateSchema.safeParse({ ...base, premiumCents: "12000" }).success).toBe(false);
  });
  it("term order, unknown keys, holder shape", () => {
    expect(policyCreateSchema.safeParse({ ...base, expiresOn: "2026-01-01" }).success).toBe(false);
    expect(policyCreateSchema.safeParse({ ...base, cancelledOn: "2026-06-01" }).success).toBe(false);
    expect(policyCreateSchema.safeParse({ ...base, certificateHolders: [{ name: "" }] }).success).toBe(false);
    expect(policyCreateSchema.parse({ ...base, certificateHolders: [{ name: " Acme Auto Auction ", address: "", issuedOn: "2026-02-01" }] }).certificateHolders).toEqual([{ name: "Acme Auto Auction", address: null, issuedOn: "2026-02-01" }]);
    expect(policyCreateSchema.safeParse({ ...base, certificateHolders: [{ name: "x", extra: 1 }] }).success).toBe(false);
  });
  it("update: partial, non-empty, still ordered when both dates are present; cancel needs a reason", () => {
    expect(policyUpdateSchema.safeParse({}).success).toBe(false);
    expect(policyUpdateSchema.safeParse({ expiresOn: "2027-06-01" }).success).toBe(true);
    expect(policyUpdateSchema.safeParse({ effectiveOn: "2027-06-01", expiresOn: "2027-06-01" }).success).toBe(false);
    expect(policyCancelSchema.safeParse({ cancelledOn: "2026-06-01", cancellationReason: " " }).success).toBe(false);
    expect(policyListQuerySchema.parse({ includeEnded: "1" })).toEqual({ includeEnded: true });
  });
});
