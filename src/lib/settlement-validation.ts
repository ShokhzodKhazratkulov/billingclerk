import { z } from "zod";
import { parseDateDayStrict } from "./date-utils";
import { SETTLEMENT_ELIGIBILITY_BASES } from "./settlement-eligibility-basis";
import { COD_SETTLEMENT_POLICIES } from "./settlement-policy";

/** Preview/create a settlement. Load earnings are server-derived; clients may
 * only add bounded manual lines and confirm bounded server proposals. */
export const settlementCreateSchema = z.object({
  driverId: z.string().min(1, "driverId is required"),
  periodStart: z.string().min(1, "periodStart is required"),
  periodEnd: z.string().min(1, "periodEnd is required"),
  adjustments: z.array(z.object({
    kind: z.enum(["deduction", "advance"]),
    label: z.string().min(1).max(200),
    amountCents: z.number().int().nonnegative(),
  })).max(200).optional().default([]),
  proposalOverrides: z.array(z.object({
    loadId: z.string().min(1),
    sourceType: z.enum(["claim", "cod"]),
    action: z.enum(["adjust", "remove"]),
    amountCents: z.number().int().nonnegative().optional(),
    codPolicy: z.enum(COD_SETTLEMENT_POLICIES).optional(),
    reason: z.string().trim().min(3).max(500),
  }).superRefine((value, ctx) => {
    if (value.sourceType === "cod" && value.action === "remove") {
      ctx.addIssue({ code: "custom", message: "COD proposals must be zeroed, not removed" });
    }
    if (value.sourceType === "claim" && value.codPolicy !== undefined) {
      ctx.addIssue({ code: "custom", message: "Claim proposals do not carry a COD policy" });
    }
  })).max(200).optional().default([]),
  notes: z.string().max(2000).optional().nullable(),
  preview: z.boolean().optional().default(false),
  expectedEligibilityBasis: z.enum(SETTLEMENT_ELIGIBILITY_BASES).optional(),
  expectedPreviewDigest: z.string().min(1).max(200).optional(),
});

export const settlementUpdateSchema = z.object({
  id: z.string().min(1, "id is required"),
  status: z.enum(["Draft", "Finalized", "Paid", "Voided"]).optional(),
  paymentMethod: z.string().max(80).optional().nullable(),
  paidDate: z.string()
    .refine((value) => parseDateDayStrict(value) != null, "paidDate must be a real YYYY-MM-DD date")
    .optional()
    .nullable(),
  notes: z.string().max(2000).optional().nullable(),
  voidReason: z.string().trim().min(3).max(500).optional().nullable(),
}).superRefine((value, ctx) => {
  if (value.status === "Voided" && value.voidReason == null) {
    ctx.addIssue({
      code: "custom",
      message: "voidReason is required when voiding a settlement",
      path: ["voidReason"],
    });
  }
});

/** Stable-ID Draft proposal edit. expectedVersion closes stale-tab overwrite. */
export const settlementProposalLineUpdateSchema = z.object({
  settlementId: z.string().min(1),
  lineId: z.string().min(1),
  expectedVersion: z.number().int().nonnegative(),
  action: z.enum(["adjust", "remove"]),
  amountCents: z.number().int().nonnegative().optional(),
  codPolicy: z.enum(COD_SETTLEMENT_POLICIES).optional(),
  reason: z.string().trim().min(3).max(500),
});

export const settlementRecurringWaiveSchema = z.object({
  settlementId: z.string().min(1),
  lineId: z.string().min(1),
  expectedVersion: z.number().int().nonnegative(),
  waived: z.boolean(),
  reason: z.string().trim().min(3).max(500),
});

export const settlementPolicySettingsSchema = z.object({
  orgPolicy: z.enum(COD_SETTLEMENT_POLICIES).optional(),
  eligibilityBasis: z.enum(SETTLEMENT_ELIGIBILITY_BASES).optional(),
  driverId: z.string().min(1).optional(),
  driverPolicy: z.enum(COD_SETTLEMENT_POLICIES).nullable().optional(),
}).refine(
  (value) =>
    value.orgPolicy !== undefined ||
    value.eligibilityBasis !== undefined ||
    value.driverPolicy !== undefined,
  { message: "orgPolicy, eligibilityBasis, or driverPolicy is required" }
).refine(
  (value) => value.driverPolicy === undefined || value.driverId !== undefined,
  { message: "driverId is required with driverPolicy" }
);
