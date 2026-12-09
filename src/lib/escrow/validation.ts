import { z } from "zod";
import { ESCROW_STATUSES, ESCROW_TEXT_LIMITS, MAX_ESCROW_CENTS } from "./vocabulary";

const cents = z.number().int().min(0).max(MAX_ESCROW_CENTS);
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v === "" ? null : v ?? null));

/** PUT /api/drivers/[id]/escrow — the plan. Integer cents on the wire (C-5). */
export const escrowUpsertSchema = z.object({
  targetCents: cents,
  perSettlementCents: cents.min(1),
  notes: optionalText(ESCROW_TEXT_LIMITS.notes),
}).strict();
/** POST /api/drivers/[id]/escrow/release — a refund request the next draft pays. */
export const escrowReleaseSchema = z.object({
  amountCents: cents.min(1),
  reason: z.string().trim().min(1).max(ESCROW_TEXT_LIMITS.reason),
}).strict();
export const escrowStatusSchema = z.object({ status: z.enum(ESCROW_STATUSES) }).strict();

export type EscrowUpsertInput = z.infer<typeof escrowUpsertSchema>;
export type EscrowReleaseInput = z.infer<typeof escrowReleaseSchema>;
export type EscrowStatusInput = z.infer<typeof escrowStatusSchema>;
