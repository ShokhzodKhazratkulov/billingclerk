/**
 * AR-agent — per-broker payment-behavior statistics (Stage 3, part a).
 *
 * PURE + ZERO server imports (only ./date-utils, which is itself pure — C-8-safe).
 * The escalation ladder in propose.ts decides "past due vs THIS broker's own norm",
 * not the calendar alone, so it needs each broker's historical payment behavior:
 * how late they typically pay, whether they short-pay, and how much they currently
 * owe. This module computes that from paid-invoice history and open exposure, with
 * NO I/O — the replay eval and golden unit tests run it offline on synthetic
 * fixtures.
 *
 * DESIGN DOCTRINE (locked): risk scoring is DETERMINISTIC CODE, no LLM. Every
 * number here is a plain statistic over the rows the caller passed in.
 *
 * MONEY (C-5): short-pay compares integer cents (paidAmountCents < grossRate).
 * paidAmountCents is NULLABLE and NULL means UNKNOWN (never 0 — a stored 0 would
 * mean "paid literally nothing", a distinct fact). NULL-amount rows are EXCLUDED
 * from the short-pay denominator entirely — never coerced to 0, which would
 * fabricate a short-pay on every legacy row.
 */
import { dayNumberUTC } from "@/lib/date-utils";

/**
 * One PAID invoice's minimal shape for behavior stats. The caller (run.ts) selects
 * exactly these off Financials (+ the load's customerId). All money is integer
 * cents; dueDate/paidDate are the canonical Financials timestamps.
 */
export interface PaidInvoiceRow {
  customerId: string;
  dueDate: Date | string | null;
  paidDate: Date | string | null;
  /** Integer cents actually received. NULL = unknown (NEVER treat as 0). */
  paidAmountCents: number | null;
  /** Integer cents billed (Financials.grossRate). */
  grossRate: number;
}

/**
 * One OPEN (billed, unpaid) invoice's minimal shape, for the open-exposure sum.
 * paidDate is NULL by definition of "open"; the caller filters to open rows.
 */
export interface OpenInvoiceRow {
  customerId: string;
  /** Integer cents billed. */
  grossRate: number;
}

/**
 * Per-broker behavior profile. `daysLate` values are SIGNED calendar-day diffs
 * (paidDate − dueDate): positive = paid N days AFTER due, negative = paid EARLY,
 * 0 = paid on the due day. medianDaysLate is the broker's OWN norm the ladder
 * measures against; p90 is the tail (a "usually 30 but sometimes 60" broker).
 */
export interface BrokerRisk {
  customerId: string;
  /** Count of paid invoices with BOTH a dueDate and a paidDate (the stat sample). */
  paidCount: number;
  /** Median signed days-late over the sample. null when paidCount === 0. */
  medianDaysLate: number | null;
  /** 90th-percentile signed days-late over the sample. null when paidCount === 0. */
  p90DaysLate: number | null;
  /**
   * Fraction (0..1) of KNOWN-amount paid invoices that were short-paid
   * (paidAmountCents < grossRate). Denominator EXCLUDES NULL-amount rows (unknown,
   * not zero — C-5). null when there are no known-amount rows.
   */
  shortPayRate: number | null;
  /** Count of paid invoices whose paidAmountCents is known (non-null). */
  knownAmountCount: number;
  /** Sum of billed cents on this broker's OPEN (billed, unpaid) invoices. */
  openExposureCents: number;
  /**
   * True when the paid sample is too small (< MIN_HISTORY) to trust the broker's
   * OWN norm — the ladder falls back to terms-based expectations and CAPS at level
   * 2 for these brokers (never a "final notice"/"flag-for-call" on thin history).
   */
  lowConfidence: boolean;
}

/**
 * Below this many paid invoices, a broker's own median/p90 is statistically
 * meaningless — we mark it lowConfidence and the ladder falls back to terms-based
 * expectations (propose.ts) and caps escalation at level 2. Live context: 1,222
 * paid invoices total, only 13 brokers have >=5; most brokers are thin-history.
 */
export const MIN_HISTORY = 3;

/** Signed calendar-day diff paidDate − dueDate; null if either date is missing/bad. */
function signedDaysLate(dueDate: Date | string | null, paidDate: Date | string | null): number | null {
  if (dueDate == null || paidDate == null) return null;
  const due = new Date(dueDate);
  const paid = new Date(paidDate);
  if (isNaN(due.getTime()) || isNaN(paid.getTime())) return null;
  // Calendar-day diff via the app's day authority — never an epoch-instant floor
  // (that mis-buckets across a day boundary, the daysPastDue class C-5 fix). A
  // load paid the day after it was due is +1, regardless of time-of-day.
  return dayNumberUTC(paid) - dayNumberUTC(due);
}

/**
 * Median of a numeric array (NOT required to be pre-sorted). Even-length →
 * average of the two middle values. Empty → null. Pure; does not mutate input.
 */
export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * The p-th percentile (0..1) of a numeric array by the nearest-rank method
 * (ceil(p·n)), clamped into range. p90 of a 10-element sample is the 9th-smallest.
 * Empty → null. Pure; does not mutate input.
 */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil(p * sorted.length);
  const idx = Math.min(Math.max(rank - 1, 0), sorted.length - 1);
  return sorted[idx];
}

/**
 * Compute per-broker risk profiles from paid history + open invoices. Pure: same
 * inputs → same output, no clock read, no I/O.
 *
 * @param paidRows  paid invoices (dueDate/paidDate/paidAmountCents/grossRate/customerId)
 * @param openRows  billed-unpaid invoices (customerId/grossRate) for open exposure
 * @returns Map keyed by customerId. A broker present ONLY in openRows still gets a
 *   row (paidCount 0, lowConfidence true, exposure summed) so the proposer can
 *   reason about a broker we've billed but never been paid by.
 */
export function computeBrokerRisk(
  paidRows: PaidInvoiceRow[],
  openRows: OpenInvoiceRow[]
): Map<string, BrokerRisk> {
  // Bucket the signed days-late samples + known-amount short-pay tallies per broker.
  const lateByBroker = new Map<string, number[]>();
  const knownAmountByBroker = new Map<string, { known: number; short: number }>();

  for (const row of paidRows) {
    const late = signedDaysLate(row.dueDate, row.paidDate);
    if (late !== null) {
      const arr = lateByBroker.get(row.customerId) ?? [];
      arr.push(late);
      lateByBroker.set(row.customerId, arr);
    }
    // Short-pay only over KNOWN amounts. NULL = unknown → excluded from BOTH the
    // numerator and denominator (never coerced to 0 — C-5). A stored 0 IS a known
    // amount (paid nothing) and counts as a short-pay against any positive gross.
    if (row.paidAmountCents !== null) {
      const tally = knownAmountByBroker.get(row.customerId) ?? { known: 0, short: 0 };
      tally.known += 1;
      if (row.paidAmountCents < row.grossRate) tally.short += 1;
      knownAmountByBroker.set(row.customerId, tally);
    }
  }

  // Sum open exposure per broker.
  const exposureByBroker = new Map<string, number>();
  for (const row of openRows) {
    exposureByBroker.set(row.customerId, (exposureByBroker.get(row.customerId) ?? 0) + row.grossRate);
  }

  // Every broker that appears in ANY of the three maps gets a profile.
  const allCustomerIds = new Set<string>([
    ...lateByBroker.keys(),
    ...knownAmountByBroker.keys(),
    ...exposureByBroker.keys(),
  ]);

  const out = new Map<string, BrokerRisk>();
  for (const customerId of allCustomerIds) {
    const lates = lateByBroker.get(customerId) ?? [];
    const tally = knownAmountByBroker.get(customerId) ?? { known: 0, short: 0 };
    out.set(customerId, {
      customerId,
      paidCount: lates.length,
      medianDaysLate: median(lates),
      p90DaysLate: percentile(lates, 0.9),
      shortPayRate: tally.known > 0 ? tally.short / tally.known : null,
      knownAmountCount: tally.known,
      openExposureCents: exposureByBroker.get(customerId) ?? 0,
      lowConfidence: lates.length < MIN_HISTORY,
    });
  }
  return out;
}
