/**
 * Payment vocabulary — ZERO-SERVER-IMPORT module.
 *
 * Declares every closed vocabulary used in the ACC-1 payment ledger.
 * Modelled on src/lib/settlement-kinds.ts — the same design rationale applies:
 * direction membership is declared ONCE here so every branch can ask this module
 * rather than duplicating string literals. payment-vocabulary.test.ts asserts
 * set equality against the migration SQL (lockstep guard, C-24).
 *
 * ZERO-SERVER-IMPORT: this file imports NOTHING. A "use client" component
 * importing from here (e.g. billing/payment-post-dialog.tsx) must not break
 * the build with "Can\'t resolve 'dns'" (C-8). The zero-import property is
 * asserted by payment-vocabulary.test.ts.
 *
 * Direction semantics (architecture amendment wins — see WAVE_C_ACC1_ARCHITECTURE.md):
 *   receipt     — cash received; counted in Financials.paidAmountCents.
 *   shortpay    — approved write-off for a coded disputed withholding; in writeOffCents.
 *   adjustment  — other approved non-cash balance reduction; in writeOffCents.
 *   reversal    — immutable audit evidence; excluded from BOTH caches.
 *
 * REDUCTION_DIRECTIONS is NOT introduced. No direction is inferred as a complement.
 * The vocabulary test asserts explicit membership in exactly one semantic set.
 */

// ── Direction vocabulary ───────────────────────────────────────────────────

export const PAYMENT_DIRECTIONS = [
  "receipt",
  "shortpay",
  "adjustment",
  "reversal",
] as const;

export type PaymentDirection = (typeof PAYMENT_DIRECTIONS)[number];

/** Directions that increase Financials.paidAmountCents. */
export const RECEIPT_DIRECTIONS: ReadonlySet<string> = new Set<string>(["receipt"]);

/** Directions that increase Financials.writeOffCents (approved non-cash reductions). */
export const WRITE_OFF_DIRECTIONS: ReadonlySet<string> = new Set<string>([
  "shortpay",
  "adjustment",
]);

/**
 * Directions that appear only as audit evidence and are excluded from BOTH
 * derived caches. A reversal atomically soft-voids the original posting but
 * is not itself counted in either sum.
 */
export const AUDIT_ONLY_DIRECTIONS: ReadonlySet<string> = new Set<string>(["reversal"]);

/** True when this direction is counted in paidAmountCents. */
export function isReceiptDirection(direction: string): boolean {
  return RECEIPT_DIRECTIONS.has(direction);
}

/** True when this direction is counted in writeOffCents. */
export function isWriteOffDirection(direction: string): boolean {
  return WRITE_OFF_DIRECTIONS.has(direction);
}

/** True when this direction is audit-only (reversal). */
export function isAuditOnlyDirection(direction: string): boolean {
  return AUDIT_ONLY_DIRECTIONS.has(direction);
}

// ── Method vocabulary ──────────────────────────────────────────────────────

export const PAYMENT_METHODS = [
  "check",
  "ach",
  "wire",
  "card",
  "cash",
  "cod",
  "factor-advance",
  "offset",
  "unknown",
] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

// ── Actor kind vocabulary ──────────────────────────────────────────────────

export const ACTOR_KINDS = [
  "user",
  "recon-agent",
  "telegram",
  "qbo",
  "backfill",
] as const;

export type ActorKind = (typeof ACTOR_KINDS)[number];

// ── Short-pay reason codes ─────────────────────────────────────────────────

/**
 * Closed reason codes for shortpay rows. Factor/quick-pay deductions are NOT
 * here — those belong on receipt.feeCents (M-9, architecture amendment).
 */
export const SHORT_PAY_REASON_CODES = [
  "damage-chargeback",
  "late-fee",
  "rate-dispute",
  "detention-denied",
  "duplicate-offset",
  "fuel-advance-offset",
  "unknown",
] as const;

export type ShortPayReasonCode = (typeof SHORT_PAY_REASON_CODES)[number];

// ── Batch status vocabulary ────────────────────────────────────────────────

export const BATCH_STATUSES = ["open", "balanced", "discrepant", "voided"] as const;

export type BatchStatus = (typeof BATCH_STATUSES)[number];
