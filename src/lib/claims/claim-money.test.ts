import { describe, expect, it } from "vitest";
import { MoneyError } from "@/lib/money";
import { adjudicationDisplay, netClaimCostCents, shapeClaimLoadSummary } from "./claim-view";
import {
  claimCostCreateSchema,
  claimCreateSchema,
  claimLinkDetailSchema,
  claimTransitionSchema,
  claimUpdateSchema,
  optionalCents,
  requiredCents,
} from "./claim-validation";

/**
 * §8.7 — C-5 at the wire, the plan's full battery, for EVERY money field the
 * claim routes accept: claimedAmountCents, approvedAmountCents,
 * reserveAmountCents, deductibleCents, estimateCents, ClaimCost.amountCents.
 * The wire schema decides accept/refuse; the route edge (optionalCents /
 * requiredCents) converts ONCE; `"500,00"` is refused with a message naming
 * the period (D-6); absent is ABSENT (null), never 0; null approved never
 * enters arithmetic.
 */
const REQUEST_ID = "7c9f3d2e-1a4b-4c8d-9e0f-123456789abc";
const base = { requestId: REQUEST_ID, claimType: "CargoDamage" as const };

const MONEY_FIELDS = [
  { field: "claimedAmountCents", schema: claimCreateSchema, build: (v: unknown) => ({ ...base, claimedAmountCents: v }) },
  { field: "approvedAmountCents", schema: claimTransitionSchema, build: (v: unknown) => ({ action: "transition", expectedVersion: 0, to: "Approved", approvedAmountCents: v }) },
  { field: "reserveAmountCents", schema: claimUpdateSchema, build: (v: unknown) => ({ action: "update", expectedVersion: 0, reserveAmountCents: v }) },
  { field: "deductibleCents", schema: claimUpdateSchema, build: (v: unknown) => ({ action: "update", expectedVersion: 0, deductibleCents: v }) },
  { field: "estimateCents", schema: claimLinkDetailSchema, build: (v: unknown) => ({ expectedVersion: 0, damageId: "d1", estimateCents: v }) },
  { field: "amountCents", schema: claimCostCreateSchema, build: (v: unknown) => ({ expectedVersion: 0, category: "Repair", direction: "Cost", amountCents: v, description: "x" }) },
] as const;

describe("claim money at the wire (C-5)", () => {
  for (const { field, schema, build } of MONEY_FIELDS) {
    describe(field, () => {
      it('accepts "1,200,000" → 120000000, "$500.00" → 50000, "1,500.00" → 150000', () => {
        for (const [input, cents] of [
          ["1,200,000", 120000000],
          ["$500.00", 50000],
          ["1,500.00", 150000],
        ] as const) {
          expect(schema.safeParse(build(input)).success, `${field} ${input}`).toBe(true);
          expect(optionalCents(input)).toBe(cents);
        }
      });

      it('refuses "500,00" with a message naming the period (D-6)', () => {
        const parsed = schema.safeParse(build("500,00"));
        expect(parsed.success).toBe(false);
        const messages = parsed.success ? [] : parsed.error.issues.map((i) => i.message);
        expect(messages.join(" ")).toMatch(/period/);
        expect(() => optionalCents("500,00")).toThrow(MoneyError);
      });

      it('refuses "abc", "12-15-2026", -5 and {evil:true} at the schema', () => {
        for (const bad of ["abc", "12-15-2026", -5, { evil: true }]) {
          expect(schema.safeParse(build(bad)).success, `${field} ${JSON.stringify(bad)}`).toBe(false);
        }
      });

      it('"" and null are ABSENT at the edge (null), never 0', () => {
        expect(optionalCents("")).toBeNull();
        expect(optionalCents(null)).toBeNull();
        expect(optionalCents(undefined)).toBeNull();
      });
    });
  }

  it("requiredCents: absent is a MoneyError (400), never a silent 0", () => {
    expect(() => requiredCents("", "claimedAmountCents")).toThrow(MoneyError);
    expect(() => requiredCents(null, "claimedAmountCents")).toThrow(/claimedAmountCents is required/);
    expect(requiredCents("1,500.00", "claimedAmountCents")).toBe(150000);
    expect(requiredCents(0, "amountCents")).toBe(0);
  });

  it("approvedAmountCents: null renders Not adjudicated and never enters arithmetic", () => {
    expect(adjudicationDisplay(null)).toEqual({ kind: "not-adjudicated" });
    // The ledger net ignores the claim's approved amount entirely.
    const costs = [{ direction: "Cost", amountCents: 100, voidedAt: null }];
    expect(netClaimCostCents(costs)).toBe(100);
    // The load summary keeps null for an all-null set — never 0.
    expect(shapeClaimLoadSummary({ liveCount: 3, adjudicatedCount: 0, claimedSum: 30000, approvedSum: null }).approvedCents).toBeNull();
  });

  it("netClaimCostCents throws on a non-integer amount or an unknown direction (never || 0)", () => {
    expect(() => netClaimCostCents([{ direction: "Cost", amountCents: 1.5, voidedAt: null }])).toThrow();
    expect(() => netClaimCostCents([{ direction: "Refund", amountCents: 100, voidedAt: null }])).toThrow();
  });

  it("the wire schemas are strict: repairInvoiceFileKey / approvedAmountCents / status cannot ride an update body", () => {
    expect(claimUpdateSchema.safeParse({ action: "update", expectedVersion: 0, approvedAmountCents: 100 }).success).toBe(false);
    expect(claimUpdateSchema.safeParse({ action: "update", expectedVersion: 0, status: "Approved" }).success).toBe(false);
    expect(claimLinkDetailSchema.safeParse({ expectedVersion: 0, damageId: "d", repairInvoiceFileKey: "documents/x" }).success).toBe(false);
  });
});
