import { describe, expect, it } from "vitest";
import { CLAIM_STATUSES } from "./claim-kinds";
import {
  ClaimViewError,
  adjudicationDisplay,
  claimHeadline,
  claimStatusTone,
  costSignedCents,
  netClaimCostCents,
  optionalCentsLabel,
  shapeClaimLoadSummary,
} from "./claim-view";

/** §8.17 — tone map total over statuses; headline; the C-5 shaping. */
describe("claim-view", () => {
  it("claimStatusTone is total over CLAIM_STATUSES and neutral for garbage", () => {
    const tones = new Set(["neutral", "info", "success", "warning", "error"]);
    for (const s of CLAIM_STATUSES) expect(tones.has(claimStatusTone(s)), s).toBe(true);
    expect(claimStatusTone("Approved")).toBe("success");
    expect(claimStatusTone("Denied")).toBe("error");
    expect(claimStatusTone("Nope")).toBe("neutral");
  });

  it("claimHeadline prefers the VIN, then the load number, and always carries number/type/status", () => {
    expect(
      claimHeadline({ claimNumber: "CLM-202608-0001", claimType: "CargoDamage", status: "Open", vin: "1HG", loadNumber: "L-1" })
    ).toBe("CLM-202608-0001 · Cargo damage · VIN 1HG · Open");
    expect(claimHeadline({ claimNumber: "CLM-202608-0002", claimType: "Other", status: "Closed", loadNumber: "L-9" })).toBe(
      "CLM-202608-0002 · Other · Load L-9 · Closed"
    );
    expect(claimHeadline({ claimNumber: "C", claimType: "Liability", status: "Voided" })).toBe("C · Liability · Voided");
  });

  it("adjudicationDisplay: null is a distinct kind, never $0.00 (C-5)", () => {
    expect(adjudicationDisplay(null)).toEqual({ kind: "not-adjudicated" });
    expect(adjudicationDisplay(undefined)).toEqual({ kind: "not-adjudicated" });
    expect(adjudicationDisplay(0)).toEqual({ kind: "amount", cents: 0, label: "$0.00" });
    expect(adjudicationDisplay(120000)).toEqual({ kind: "amount", cents: 120000, label: "$1,200.00" });
    expect(() => adjudicationDisplay(1.5)).toThrow(ClaimViewError);
    expect(() => adjudicationDisplay(-1)).toThrow(ClaimViewError);
  });

  it("optionalCentsLabel renders null as an em dash, never as money", () => {
    expect(optionalCentsLabel(null)).toBe("—");
    expect(optionalCentsLabel(50000)).toBe("$500.00");
  });

  it("costSignedCents / netClaimCostCents use the declared sign sets and skip voided rows", () => {
    expect(costSignedCents({ direction: "Cost", amountCents: 150000 })).toBe(150000);
    expect(costSignedCents({ direction: "Recovery", amountCents: 50000 })).toBe(-50000);
    expect(
      netClaimCostCents([
        { direction: "Cost", amountCents: 150000, voidedAt: null },
        { direction: "Recovery", amountCents: 50000, voidedAt: null },
        { direction: "Cost", amountCents: 999999, voidedAt: "2026-08-29T00:00:00.000Z" },
      ])
    ).toBe(100000);
  });

  it("shapeClaimLoadSummary keeps approvedCents null for an all-null set and claimed 0 for an empty set", () => {
    expect(shapeClaimLoadSummary({ liveCount: 0, adjudicatedCount: 0, claimedSum: null, approvedSum: null })).toEqual({
      liveCount: 0,
      adjudicatedCount: 0,
      claimedCents: 0,
      approvedCents: null,
    });
    expect(shapeClaimLoadSummary({ liveCount: 2, adjudicatedCount: 1, claimedSum: 250000, approvedSum: 150000 })).toEqual({
      liveCount: 2,
      adjudicatedCount: 1,
      claimedCents: 250000,
      approvedCents: 150000,
    });
  });
});
