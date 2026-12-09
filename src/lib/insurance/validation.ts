/**
 * The wire boundary for the insurance register (SAF-3). `.strict()`
 * throughout; every money field is integer cents on the wire (a dollar
 * string is a 400, C-5); certificate holders are a bounded list.
 * ZERO-SERVER-IMPORT.
 */
import { z } from "zod";
import { parseDateDayStrict } from "@/lib/date-utils";
import { COVERAGE_KINDS, INSURANCE_TEXT_LIMITS, MAX_CERTIFICATE_HOLDERS, MAX_INSURANCE_CENTS } from "./vocabulary";

const dayString = z.string().refine((v) => parseDateDayStrict(v) !== null, { message: "Use YYYY-MM-DD" });
const optionalText = (max: number) =>
  z.string().trim().max(max).nullable().optional().transform((v) => (v === "" ? null : v ?? null));
const cents = z.number().int().min(0).max(MAX_INSURANCE_CENTS);
const optionalCents = cents.nullable().optional().transform((v) => v ?? null);

export const certificateHolderSchema = z.object({
  name: z.string().trim().min(1).max(INSURANCE_TEXT_LIMITS.holderName),
  address: optionalText(INSURANCE_TEXT_LIMITS.holderAddress),
  issuedOn: dayString.nullable().optional().transform((v) => v ?? null),
}).strict();
export type CertificateHolder = z.infer<typeof certificateHolderSchema>;

const shape = {
  coverageKind: z.enum(COVERAGE_KINDS),
  insurerName: z.string().trim().min(1).max(INSURANCE_TEXT_LIMITS.insurerName),
  policyNumber: z.string().trim().min(1).max(INSURANCE_TEXT_LIMITS.policyNumber),
  agentName: optionalText(INSURANCE_TEXT_LIMITS.agentName),
  agentPhone: optionalText(INSURANCE_TEXT_LIMITS.agentPhone),
  agentEmail: optionalText(INSURANCE_TEXT_LIMITS.agentEmail),
  /** Per-occurrence limit, integer cents. */
  limitCents: cents,
  aggregateLimitCents: optionalCents,
  deductibleCents: optionalCents,
  /** Annual premium, integer cents. */
  premiumCents: optionalCents,
  effectiveOn: dayString,
  expiresOn: dayString,
  certificateHolders: z.array(certificateHolderSchema).max(MAX_CERTIFICATE_HOLDERS).default([]),
  notes: optionalText(INSURANCE_TEXT_LIMITS.notes),
};
const dateOrder = (v: { effectiveOn?: string; expiresOn?: string }) => !v.effectiveOn || !v.expiresOn || v.effectiveOn < v.expiresOn;

export const policyCreateSchema = z.object(shape).strict().refine(dateOrder, { message: "expiresOn must be after effectiveOn", path: ["expiresOn"] });
export const policyUpdateSchema = z.object({ ...shape, certificateHolders: z.array(certificateHolderSchema).max(MAX_CERTIFICATE_HOLDERS) }).partial().strict()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to update" })
  .refine(dateOrder, { message: "expiresOn must be after effectiveOn", path: ["expiresOn"] });
export const policyCancelSchema = z.object({
  cancelledOn: dayString,
  cancellationReason: z.string().trim().min(1).max(INSURANCE_TEXT_LIMITS.cancellationReason),
}).strict();
export const policyListQuerySchema = z.object({
  coverageKind: z.enum(COVERAGE_KINDS).optional(),
  includeEnded: z.enum(["1", "0"]).optional().transform((v) => v === "1"),
}).strict();

export type PolicyCreateInput = z.infer<typeof policyCreateSchema>;
export type PolicyCreateBody = z.input<typeof policyCreateSchema>;
export type PolicyUpdateInput = z.infer<typeof policyUpdateSchema>;
export type PolicyUpdateBody = z.input<typeof policyUpdateSchema>;
export type PolicyCancelInput = z.infer<typeof policyCancelSchema>;
export type PolicyListQuery = z.infer<typeof policyListQuerySchema>;
