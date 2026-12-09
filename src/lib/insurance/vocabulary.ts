/**
 * THE insurance vocabulary (SAF-3 / Wave D): coverage kinds, the money cap,
 * text limits — declared ONCE and mirrored by the CHECK constraints in
 * prisma/migrations/20260907160000_insurance_policies (lockstep-asserted by
 * insurance-lockstep.test.ts, C-24). ZERO-SERVER-IMPORT: imports nothing.
 *
 * Money on a policy (limits, deductible, premium) is integer cents through
 * money.ts at the wire (validation.ts); nothing here is arithmetic.
 */
export const COVERAGE_KINDS = ["AutoLiability", "GeneralLiability", "Cargo", "PhysicalDamage", "WorkersComp", "Umbrella", "NonTruckingLiability", "TrailerInterchange", "Other"] as const;
export type CoverageKind = (typeof COVERAGE_KINDS)[number];
export const COVERAGE_KIND_LABELS: Readonly<Record<CoverageKind, string>> = {
  AutoLiability: "Auto liability",
  GeneralLiability: "General liability",
  Cargo: "Motor truck cargo",
  PhysicalDamage: "Physical damage",
  WorkersComp: "Workers' compensation",
  Umbrella: "Umbrella / excess",
  NonTruckingLiability: "Non-trucking liability",
  TrailerInterchange: "Trailer interchange",
  Other: "Other",
};
export function isCoverageKind(v: unknown): v is CoverageKind { return typeof v === "string" && (COVERAGE_KINDS as readonly string[]).includes(v); }

/** $20,000,000.00 — an INT32 cents column like every other *Cents column in
 *  the schema (InsurancePolicy_money_check); above any limit a car-haul
 *  carrier of this size holds, and a larger umbrella is a schema change. */
export const MAX_INSURANCE_CENTS = 2_000_000_000;
export const MAX_CERTIFICATE_HOLDERS = 100;

/** Mirrors InsurancePolicy_text_check. */
export const INSURANCE_TEXT_LIMITS = {
  insurerName: 160,
  policyNumber: 80,
  agentName: 120,
  agentPhone: 40,
  agentEmail: 160,
  cancellationReason: 500,
  notes: 2000,
  holderName: 160,
  holderAddress: 300,
} as const;

/** The compliance catalog triple whose lead days govern "expiring soon" for
 *  policies — ONE authority for the threshold (C-31); the register never
 *  declares its own. */
export const INSURANCE_LEAD_DAYS_TRIPLE = { subjectType: "Org", category: "InsuranceCertificate" } as const;
