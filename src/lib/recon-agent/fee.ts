/**
 * Reconciliation agent (REC-1) — the PURE QuickPay/factoring fee math, shared so
 * the matcher and (later) the QBO read-back speak ONE fee vocabulary. No db/fetch.
 *
 * REUSE, not re-implement (ENGINEERING_STANDARDS "no logic duplicated"): the fee
 * ceiling here is the SAME half-up cents formula qbo/invoice-sync.ts's
 * qboInvoiceCollectedWithFee applies — round(total × feePct/100) via money.ts's
 * roundCents. That module compares a QBO *Balance* against the ceiling; the matcher
 * compares a *paid amount* against gross. Both need the same primitive: "given a
 * gross and a broker's fee %, what NET do we expect, and is an observed amount within
 * the factor's cut of the gross?" — so the primitive lives HERE and both call it.
 *
 * WHY (P0-2 / roadmap §3, RPM): a factoring broker (RPM QuickPay) pays a short
 * percentage — 94% for a 6% fee — so the remittance names an amount BELOW the gross
 * by exactly the fee. Without this tolerance every factored payment reads as a
 * short-pay exception. The tolerance is a FLOOR (net expected) ≤ observed ≤ gross:
 * an exact-gross payment always passes, a within-fee short payment passes, a payment
 * SHORTER than net-of-fee is a genuine short-pay to escalate (never auto-absorbed).
 */
import { roundCents } from "@/lib/money";

/**
 * The fee amount (integer cents, half-up) a broker withholds on a gross at feePct.
 * feePct is a PERCENTAGE 0–100 (like Driver.marginPercent / Customer.quickPayFeePercent
 * — NOT money). A null/0/negative/non-finite feePct means NO factoring → 0 fee (the
 * exact-amount rule only). grossCents must be a non-negative finite integer-cents
 * amount; a garbage gross yields 0 fee (the caller's amount compare then just needs
 * an exact hit). Same rounding policy as qboInvoiceCollectedWithFee (roundCents).
 */
export function feeCeilingCents(grossCents: number, feePct: number | null | undefined): number {
  if (!Number.isFinite(grossCents) || grossCents <= 0) return 0;
  if (feePct == null || !Number.isFinite(feePct) || feePct <= 0) return 0;
  // Cap feePct at 100 defensively — a >100% "fee" would make net negative, which is
  // never a real factoring cut. money.ts owns the half-up rounding (never inline).
  const pct = Math.min(feePct, 100);
  return roundCents(grossCents * (pct / 100));
}

/**
 * The NET amount (integer cents) we expect a factoring broker to actually remit on a
 * gross: gross − feeCeiling. This is the LOWER bound of the acceptable-payment band.
 * For a non-factoring broker (feePct null/0) net === gross (exact only).
 */
export function netExpectedCents(grossCents: number, feePct: number | null | undefined): number {
  return grossCents - feeCeilingCents(grossCents, feePct);
}

/**
 * Does an OBSERVED paid amount (integer cents) reconcile to a gross within the
 * broker's fee tolerance? True when netExpected ≤ observed ≤ gross — i.e. the payment
 * is exactly the gross, OR short by no more than the factor's fee. Conservative by
 * design (payment truth is sacred):
 *  - An observed amount SHORTER than net-of-fee is a genuine short-pay → false
 *    (the matcher yields "amount-mismatch"; a human decides — roadmap gate §4.2).
 *  - An observed amount OVER the gross (overpay) is → false here (it's not "within
 *    tolerance"; the matcher classifies it as an amount-mismatch/over-pay exception).
 *  - amountCents null on the evidence NEVER reaches here (the matcher guards it).
 * All integer cents; no float compares (C-5).
 */
export function amountWithinFeeTolerance(
  observedCents: number,
  grossCents: number,
  feePct: number | null | undefined
): boolean {
  if (!Number.isFinite(observedCents) || !Number.isFinite(grossCents)) return false;
  if (observedCents === grossCents) return true; // exact — fee-independent, always ok
  const floor = netExpectedCents(grossCents, feePct);
  return observedCents >= floor && observedCents <= grossCents;
}
