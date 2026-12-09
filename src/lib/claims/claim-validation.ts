import { z } from "zod";
import { MoneyError, normalizeDollarInput, toCents } from "@/lib/money";
import { parseDateDayStrict, startOfDayUTC } from "@/lib/date-utils";
import {
  CLAIM_COST_CATEGORIES,
  CLAIM_COST_DIRECTIONS,
  CLAIM_STATUSES,
  CLAIM_TYPES,
} from "./claim-kinds";

/**
 * Trust boundary for every claim route (spec §4.1/§5.9). ZERO-SERVER-IMPORT
 * (zod + the vocabulary leaf + money.ts + date-utils.ts, none of which import
 * anything server-side) so the "New claim" dialog can mirror it inline.
 *
 * Money crosses the wire as `dollarish` (number | string | null — the
 * validation.ts:111-121 shape, re-declared here so validation.ts stays under
 * its LOC pin) and is converted ONCE, at the route edge, by the two helpers
 * below. `"1,500.00"` and `"$1,500"` pass; `"1500,00"` is REFUSED with a
 * message naming the period (D-6) — there is no unambiguous reading of a
 * comma-decimal in a US carrier's TMS and C-5 says throw, never guess.
 * `""`/null → ABSENT (never 0) for nullable columns; a required field that
 * arrives absent throws MoneyError → 400.
 *
 * Every text field carries `.min(1)` so "" can never reach a
 * `length(...) BETWEEN 1 AND N` CHECK as a raw 23514 (the compliance G4/L5-F5
 * lesson); `.optional().nullable()` still lets the field be omitted or
 * explicitly cleared. Every body schema is `.strict()` (C-6: a client may not
 * smuggle `approvedAmountCents`, `status`, `repairInvoiceFileKey` or any
 * subject id the writer resolves itself).
 */
const MONEY_MESSAGE = "must be a non-negative dollar amount — use a period for cents (e.g. 1500.00)";

export const dollarish = z
  .union([z.number(), z.string()])
  .optional()
  .nullable()
  .refine(
    (v) => v === undefined || v === null || v === "" || normalizeDollarInput(v) !== null,
    { message: MONEY_MESSAGE }
  );

/** Absent ("", null, undefined) → null; present → integer cents; garbage → MoneyError. */
export function optionalCents(value: number | string | null | undefined): number | null {
  const normalized = normalizeDollarInput(value);
  if (normalized === null) {
    throw new MoneyError(`unreadable money value ${JSON.stringify(value)} — ${MONEY_MESSAGE}`);
  }
  if (normalized === "") return null;
  return toCents(normalized);
}

/** Like optionalCents but absent is a 400, not a 0 (C-5: never `|| 0`). */
export function requiredCents(value: number | string | null | undefined, field: string): number {
  const cents = optionalCents(value);
  if (cents === null) throw new MoneyError(`${field} is required`);
  return cents;
}

const dayStringOrEmpty = z
  .string()
  .max(40)
  .optional()
  .nullable()
  .refine(
    (value) => value === undefined || value === null || value === "" || parseDateDayStrict(value) != null,
    { message: "must be a real YYYY-MM-DD date" }
  );

/** Day-string → Date (UTC midnight) or null when absent. Only ever called
 *  on a value the schema above already accepted. */
export function dayOrNull(value: string | null | undefined): Date | null {
  if (value === undefined || value === null || value === "") return null;
  return parseDateDayStrict(value);
}

/** R-7: a report date cannot be in the future. */
const notFutureDay = (value: string | null | undefined): boolean => {
  const day = dayOrNull(value);
  return day === null || day.getTime() <= startOfDayUTC(new Date()).getTime();
};

const id = () => z.string().trim().min(1).max(100);
const text = (max: number) => z.string().trim().min(1).max(max).optional().nullable();

const insurerFields = {
  insurerName: text(200),
  policyNumber: text(120),
  insurerClaimNumber: text(120),
  adjusterName: text(200),
  adjusterPhone: text(60),
  adjusterEmail: text(320),
};

const editableFields = {
  incidentDate: dayStringOrEmpty,
  reportedDate: dayStringOrEmpty.refine(notFutureDay, { message: "reportedDate cannot be in the future" }),
  description: text(4000),
  claimedAmountCents: dollarish,
  reserveAmountCents: dollarish,
  deductibleCents: dollarish,
  customerId: id().optional().nullable(),
  accidentId: id().optional().nullable(),
  ...insurerFields,
};

/** Body of POST /api/claims. `requestId` is the idempotency key (uuid). */
export const claimCreateSchema = z
  .object({
    requestId: z.uuid(),
    claimType: z.enum(CLAIM_TYPES),
    loadId: id().optional().nullable(),
    inspectionId: id().optional().nullable(),
    vehicleId: id().optional().nullable(),
    ...editableFields,
  })
  .strict();
export type ClaimCreateBody = z.infer<typeof claimCreateSchema>;

const expectedVersion = z.number().int().min(0);

/** PATCH /api/claims/[id] {action:"update"} — fields only; never status,
 *  approvedAmountCents, claimNumber, a subject id (other than customerId) or
 *  voided* (C-2: the transition writer is the only path to those). */
export const claimUpdateSchema = z
  .object({
    action: z.literal("update"),
    expectedVersion,
    ...editableFields,
  })
  .strict();
export type ClaimUpdateBody = z.infer<typeof claimUpdateSchema>;

/** PATCH /api/claims/[id] {action:"transition"}. */
export const claimTransitionSchema = z
  .object({
    action: z.literal("transition"),
    expectedVersion,
    to: z.enum(CLAIM_STATUSES),
    approvedAmountCents: dollarish,
    reason: text(2000),
  })
  .strict();
export type ClaimTransitionBody = z.infer<typeof claimTransitionSchema>;

export const claimPatchSchema = z.discriminatedUnion("action", [claimUpdateSchema, claimTransitionSchema]);

/** POST /api/claims/[id]/damages — ids only; the C-30 snapshot is copied
 *  server-side from the mark, never from the body. */
export const claimLinkSchema = z
  .object({
    expectedVersion,
    damageIds: z
      .array(id())
      .min(1)
      .max(100)
      .refine((ids) => new Set(ids).size === ids.length, "damageIds must be unique"),
  })
  .strict();

/** DELETE /api/claims/[id]/damages?damageId=&expectedVersion= (query). */
export const claimUnlinkQuerySchema = z.object({
  damageId: id(),
  expectedVersion: z.coerce.number().int().min(0),
});

/** PATCH /api/claims/[id]/damages — estimate/vendor on one link. */
export const claimLinkDetailSchema = z
  .object({
    expectedVersion,
    damageId: id(),
    estimateCents: dollarish,
    repairVendor: text(200),
  })
  .strict();

/** POST /api/claims/[id]/costs. */
export const claimCostCreateSchema = z
  .object({
    expectedVersion,
    category: z.enum(CLAIM_COST_CATEGORIES),
    direction: z.enum(CLAIM_COST_DIRECTIONS),
    amountCents: dollarish,
    description: z.string().trim().min(1).max(500),
    vendor: text(200),
    incurredOn: dayStringOrEmpty,
  })
  .strict();
export type ClaimCostCreateBody = z.infer<typeof claimCostCreateSchema>;

/** PATCH /api/claims/[id]/costs {action:"void"}. */
export const claimCostVoidSchema = z
  .object({
    action: z.literal("void"),
    expectedVersion,
    costId: id(),
    reason: z.string().trim().min(1).max(2000),
  })
  .strict();

/** GET /api/claims query. */
export const claimsQuerySchema = z.object({
  status: z.enum(CLAIM_STATUSES).optional(),
  claimType: z.enum(CLAIM_TYPES).optional(),
  loadId: id().optional(),
  vehicleId: id().optional(),
  driverId: id().optional(),
  customerId: id().optional(),
  accidentId: id().optional(),
  q: z.string().trim().min(1).max(120).optional(),
  cursor: id().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ClaimsQuery = z.infer<typeof claimsQuerySchema>;
