/**
 * Statement primitives — the pure per-statement calculations the statement
 * document is ASSEMBLED FROM, split out of statement.ts (2026-08-11, PR 0-C) so
 * the view-model module has room for Phase 11's trip rows without crossing the
 * 600-LOC ceiling. Move-only: every function below is byte-identical to its
 * former home, and statement.ts re-exports the whole surface so no caller moved.
 *
 * Money is integer CENTS throughout and every cents formula routes through
 * money.ts (splitCents / roundCents) — this module never hand-divides a total.
 *
 * NOT CLIENT-SAFE, despite containing only pure functions. `nextDrawCents` needs
 * `drawsCompleted`, and settlement.ts imports `./db` → `pg`. A `"use client"`
 * component importing this module therefore breaks `npm run build` with
 * "Can't resolve 'dns'" while tsc and vitest both stay green — defect class C-8.
 * That is exactly why settlement-kinds.ts exists as a separate zero-import tier,
 * and why statement.test.ts has to stub `./db`. If a client surface ever needs
 * installment or recurring math, extract those two functions into a new
 * zero-server-import module rather than importing this one.
 */
import type { Cents } from "./money";
import { splitCents, roundCents } from "./money";
import { drawsCompleted } from "./settlement";

// ─── 1. Installment split ────────────────────────────────────────────────────

/**
 * Split an amortized deduction's total into `installments` per-statement draws,
 * half-up, LAST installment absorbing the remainder so the draws ALWAYS sum to
 * the exact total. Thin re-export of money.splitCents so callers name the
 * statement concept ("installments") — the invariant lives in money.ts.
 */
export function splitInstallments(totalCents: Cents, installments: number): Cents[] {
  return splitCents(totalCents, installments);
}

// ─── 2. Next installment draw ────────────────────────────────────────────────

/** The plan fields the draw calc needs — a structural subset of DeductionPlan. */
export interface DrawPlan {
  totalAmountCents: Cents;
  perInstallmentCents: Cents;
  appliedCents: Cents;
  installments: number;
}

/**
 * The next installment to draw from a plan onto the current statement:
 * RE-SPLIT the remaining balance over the remaining draw count and take the
 * first part. splitCents guarantees the parts sum to the remainder exactly, so
 * by induction the drawn total always equals totalAmountCents to the cent —
 * overshoot is impossible BY CONSTRUCTION, and the plan always closes in
 * exactly `installments` draws from a fresh state.
 *
 * Why not "draw perInstallment until the last": when splitCents rounds the
 * per-installment UP (any odd-cent total over 2 installments — [501, 500]),
 * a remaining<2×per "final draw" test fires on the FIRST draw and collapses
 * the whole plan into one withholding (adversarial-review finding S1, real
 * driver-pay-timing bug). Re-splitting the remainder never distorts the
 * schedule, and it self-heals off-schedule states (a voided draw can leave
 * appliedCents between schedule boundaries).
 *
 * Draw counting comes from drawsCompleted (settlement.ts) — the SAME source
 * the "(installment K/N)" label uses, so amount and label can never disagree.
 * Returns 0 once satisfied (appliedCents >= totalAmountCents).
 */
export function nextDrawCents(plan: DrawPlan): Cents {
  const remaining = plan.totalAmountCents - plan.appliedCents;
  if (remaining <= 0) return 0;
  const drawsLeft = Math.max(1, plan.installments - drawsCompleted(plan));
  return splitCents(remaining, drawsLeft)[0];
}

// ─── 3. Recurring charge ─────────────────────────────────────────────────────

/** The recurring-deduction fields the charge calc needs. */
export interface RecurringCharge {
  flatCents: Cents;
  perMileCents: Cents;
}

/**
 * A recurring charge for one statement: flat + perMile × loadedMiles, half-up.
 * loadedMiles may be fractional (a load's distanceMiles) and null/0 → flat only.
 * The multiply routes through money.roundCents so the fractional-mile product
 * rounds under the one policy (never an inline Math.round).
 */
export function recurringChargeCents(
  rec: RecurringCharge,
  loadedMiles: number | null | undefined
): Cents {
  const miles = loadedMiles && Number.isFinite(loadedMiles) && loadedMiles > 0 ? loadedMiles : 0;
  return rec.flatCents + roundCents(rec.perMileCents * miles);
}

// ─── 4. Payroll ID (ISO-8601 year-week) ──────────────────────────────────────

/**
 * ISO-8601 year-week id for a statement's period-end, e.g. "2026-23". The week
 * belongs to the YEAR OF ITS THURSDAY (ISO rule), so a late-December date can
 * carry the next year's week 01 and an early-January date the prior year's week
 * 52/53. UTC discipline throughout (matches date-utils) so the id never drifts
 * by a day on a non-UTC host. Week is zero-padded to two digits.
 *
 * @param periodEnd "YYYY-MM-DD" (a date-only string parses as UTC midnight).
 */
export function payrollIdFor(periodEnd: string): string {
  const d = new Date(periodEnd);
  if (isNaN(d.getTime())) {
    throw new Error(`payrollIdFor: invalid date "${periodEnd}"`);
  }
  // Work on a pure UTC date (drop time-of-day).
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  // ISO weekday: Mon=1 … Sun=7.
  const isoDay = target.getUTCDay() === 0 ? 7 : target.getUTCDay();
  // Shift to the Thursday of this week — its year is the ISO week-year.
  target.setUTCDate(target.getUTCDate() + 4 - isoDay);
  const isoYear = target.getUTCFullYear();
  // Week number = weeks from Jan 1 of the ISO year to this Thursday, +1.
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const week = Math.ceil(((target.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${isoYear}-${String(week).padStart(2, "0")}`;
}

// ─── 5. YTD totals ───────────────────────────────────────────────────────────

/** A prior statement's contribution to YTD — the minimal shape ytdTotals reads. */
export interface YtdStatement {
  periodEnd: string;
  status: string;
  grossCents: Cents;
  payoutCents: Cents;
  /** Earned after all line deductions (including COD), before carry-forward. */
  netPayCents: Cents;
}

export interface YtdTotals {
  grossCents: Cents;
  payoutCents: Cents;
  netPayCents: Cents;
}

/**
 * Year-to-date gross + payout across a driver's statements. Counts ONLY
 * Finalized and Paid statements (never Draft or Voided — an unfinalized or
 * reversed statement is not earned money) whose periodEnd falls in the given
 * UTC year. periodEnd is a "YYYY-MM-DD" date-only string; its UTC year is read
 * so the boundary never drifts.
 */
export function ytdTotals(statements: YtdStatement[], year: number): YtdTotals {
  return statements.reduce<YtdTotals>(
    (acc, s) => {
      if (s.status !== "Finalized" && s.status !== "Paid") return acc;
      const d = new Date(s.periodEnd);
      if (isNaN(d.getTime()) || d.getUTCFullYear() !== year) return acc;
      return {
        grossCents: acc.grossCents + s.grossCents,
        payoutCents: acc.payoutCents + s.payoutCents,
        netPayCents: acc.netPayCents + s.netPayCents,
      };
    },
    { grossCents: 0, payoutCents: 0, netPayCents: 0 }
  );
}
