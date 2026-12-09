/**
 * Driver settlement assembly (P1). The canonical answer to "what do I owe driver
 * X for this period." Money is integer CENTS throughout (mirrors money.ts /
 * Financials); the payable total is DERIVED from the lines so a statement always
 * reconciles to the cent.
 *
 * Assembly pulls a driver's DELIVERED loads whose org-configured eligibility
 * date falls in the inclusive period and turns each load's Financials.driverPay
 * into a positive "load" line — SNAPSHOTTING the amount/date basis at assembly
 * time, so a later margin/date/config edit cannot silently change a statement.
 * Deductions and advances are entered by the owner and SUBTRACTED.
 */
import type { Prisma } from "@prisma/client";
import prisma from "./db";
import { parseDateDayStrict } from "./date-utils";
import type { Cents } from "./money";
import {
  DEFAULT_SETTLEMENT_ELIGIBILITY_BASIS,
  settlementBasisResolution,
  type SettlementBasisSource,
  type SettlementEligibilityBasis,
} from "./settlement-eligibility-basis";
import { isEarningKind, type SettlementLineKind } from "./settlement-kinds";
import { directLoadTripExclusion } from "./settlement-trip-query";

export type Db = Prisma.TransactionClient | typeof prisma;

export type SettlementStatus = "Draft" | "Finalized" | "Paid" | "Voided";

/**
 * The settlement state machine (P1-hardening). Only these transitions are legal;
 * everything else (e.g. Paid→Draft, editing a non-Draft) is rejected 409.
 *  Draft     → Finalized (freeze + consume loads) | Voided (discard a draft)
 *  Finalized → Paid (record payment)              | Voided (reverse, release loads)
 *  Paid      → Voided (reverse a paid statement,   release loads)
 *  Voided    → (terminal)
 * Only a Draft is editable (lines/period/driver). Finalized/Paid are frozen;
 * corrections happen by Void + reissue, never in-place — the TMS/accounting norm.
 */
export const SETTLEMENT_TRANSITIONS: Record<SettlementStatus, SettlementStatus[]> = {
  Draft: ["Finalized", "Voided"],
  Finalized: ["Paid", "Voided"],
  Paid: ["Voided"],
  Voided: [],
};

/** Is from→to a legal settlement status transition? (Same-state is a no-op, allowed.) */
export function canTransition(from: string, to: string): boolean {
  if (from === to) return true;
  const allowed = SETTLEMENT_TRANSITIONS[from as SettlementStatus];
  return Array.isArray(allowed) && allowed.includes(to as SettlementStatus);
}

/**
 * Parse a settlement period into a [start, end] whole-day UTC window. Settlement
 * periods are semantic YYYY-MM-DD day strings; JS Date alone is not acceptable
 * because it normalizes impossible days (2026-02-30 → Mar 2). End is pushed to
 * end-of-day so same-day loads are included.
 */
export function parsePeriod(startStr: string, endStr: string): { start: Date; end: Date } | null {
  const start = parseDateDayStrict(startStr);
  const end = parseDateDayStrict(endStr);
  if (!start || !end || start > end) return null;
  end.setUTCHours(23, 59, 59, 999);
  return { start, end };
}

/** Re-exported so the many existing `from "./settlement"` importers keep working.
 *  The value set and the earning/withholding split live in ./settlement-kinds,
 *  which has ZERO server imports so client components can share them (C-8). */
export type { SettlementLineKind };

/** A line as assembled/displayed before persistence. amountCents is a magnitude
 *  (always >= 0); the sign is implied by kind — EARNING kinds add, every other
 *  kind subtracts. Membership is declared in ./settlement-kinds; never test
 *  `kind === "load"` for a sign decision. */
export interface DraftLine {
  kind: SettlementLineKind;
  loadId: string | null;
  label: string;
  amountCents: Cents;
  waived?: boolean;
}

/** A delivered load's pay, ready to become a "load" line. */
export interface LoadPayRow {
  loadId: string;
  label: string;
  driverPay: Cents;
  loadNumber: string | null;
  pickupDate: Date | null;
  deliveryDate: Date | null;
  createdAt: Date;
  basisDate: Date;
  basisSource: SettlementBasisSource;
  basisUsedFallback: boolean;
}

export interface SettlementLoadChronology {
  id: string;
  pickupDate?: Date | null;
  deliveryDate: Date | null;
  createdAt: Date;
}

/**
 * Oldest-eligible load first. The same org-configured basis and legacy fallback
 * used by the eligibility predicate also drives ordering, so inclusion and
 * chronology can never tell two different stories. ID is the stable final
 * tie-breaker; a refresh must not reshuffle same-day loads.
 */
export function sortSettlementLoadsOldestFirst<T extends SettlementLoadChronology>(
  loads: readonly T[],
  eligibilityBasis: SettlementEligibilityBasis = DEFAULT_SETTLEMENT_ELIGIBILITY_BASIS
): T[] {
  return [...loads].sort((a, b) => {
    const aEarnedAt = settlementBasisResolution({
      pickupDate: a.pickupDate ?? null,
      deliveryDate: a.deliveryDate,
      createdAt: a.createdAt,
    }, eligibilityBasis).date.getTime();
    const bEarnedAt = settlementBasisResolution({
      pickupDate: b.pickupDate ?? null,
      deliveryDate: b.deliveryDate,
      createdAt: b.createdAt,
    }, eligibilityBasis).date.getTime();
    return aEarnedAt - bEarnedAt || a.id.localeCompare(b.id);
  });
}

function loadEligibilityWindowWhere(
  eligibilityBasis: SettlementEligibilityBasis,
  candidatePeriodStart: Date,
  candidatePeriodEnd: Date,
  instantPeriodStart: Date,
  instantPeriodEnd: Date
): Prisma.LoadWhereInput {
  if (eligibilityBasis === "pickupDate") {
    return {
      OR: [
        { pickupDate: { gte: candidatePeriodStart, lte: candidatePeriodEnd } },
        {
          pickupDate: null,
          deliveryDate: { gte: candidatePeriodStart, lte: candidatePeriodEnd },
        },
        {
          pickupDate: null,
          deliveryDate: null,
          createdAt: { gte: instantPeriodStart, lte: instantPeriodEnd },
        },
      ],
    };
  }
  return {
    OR: [
      { deliveryDate: { gte: candidatePeriodStart, lte: candidatePeriodEnd } },
      {
        deliveryDate: null,
        createdAt: { gte: instantPeriodStart, lte: instantPeriodEnd },
      },
    ],
  };
}

function isUtcDateDay(value: Date): boolean {
  return value.getUTCHours() === 0 &&
    value.getUTCMinutes() === 0 &&
    value.getUTCSeconds() === 0 &&
    value.getUTCMilliseconds() === 0;
}

function loadIsInEligibilityPeriod(
  load: SettlementLoadChronology,
  eligibilityBasis: SettlementEligibilityBasis,
  semanticPeriod: { start: Date; end: Date },
  instantPeriod: { start: Date; end: Date }
): boolean {
  const resolution = settlementBasisResolution({
    pickupDate: load.pickupDate ?? null,
    deliveryDate: load.deliveryDate,
    createdAt: load.createdAt,
  }, eligibilityBasis);
  // pickupDate/deliveryDate are mixed legacy fields: form-entered date-days are
  // stored at exactly UTC midnight, while workflow completion stamps a real
  // instant. Until provenance has its own column, that persisted distinction is
  // the only safe resolver. createdAt is always an instant. The database query
  // deliberately reads the bounded union; this exact predicate removes the
  // false start/day-after candidates that either window alone would admit.
  const period = resolution.source === "createdAt" || !isUtcDateDay(resolution.date)
    ? instantPeriod
    : semanticPeriod;
  return resolution.date >= period.start && resolution.date <= period.end;
}

/**
 * The payable total for a set of lines: sum of EARNING lines MINUS the sum of
 * deduction/advance/COD-collected lines. Never negative-clamped — a driver who owes the
 * company more than they earned (large advance recovery) yields a negative
 * payable, which the UI surfaces as "carry forward", not a silent zero.
 *
 * The earning test goes through isEarningKind, not `=== "load"`. A bare literal
 * here puts every future earning kind on the SUBTRACT branch, which pays the
 * negative of what was earned rather than failing loudly.
 */
export function computePayable(lines: Pick<DraftLine, "kind" | "amountCents" | "waived">[]): Cents {
  return lines.reduce((sum, l) => {
    const earning = isEarningKind(l.kind);
    // Waiving only ever applies to withholdings — an earning line is not
    // something the company forgives, so a waived flag on one is ignored.
    if (!earning && l.waived) return sum;
    return earning ? sum + l.amountCents : sum - l.amountCents;
  }, 0);
}

/**
 * Pull a driver's delivered-load pay for [periodStart, periodEnd] (inclusive),
 * scoped to org. P6 confirmed LoadCompensation is canonical; legacy Financials
 * remains the fallback during contract. Caller runs this inside withOrg.
 *
 * The where-clause keeps the app-layer orgId filter (defense-in-depth beneath
 * RLS) and matches on the org-configured eligibility basis. Legacy/imported
 * rows fall back through the same contract used for ordering and snapshots.
 */
export async function collectDeliveredLoadPay(
  orgId: string,
  driverId: string,
  periodStart: Date,
  periodEnd: Date,
  db: Db,
  eligibilityBasis: SettlementEligibilityBasis = DEFAULT_SETTLEMENT_ELIGIBILITY_BASIS,
  excludeTripOwned = false,
  instantPeriod: { start: Date; end: Date } = { start: periodStart, end: periodEnd }
): Promise<LoadPayRow[]> {
  const semanticPeriod = { start: periodStart, end: periodEnd };
  const candidatePeriodStart = new Date(Math.min(periodStart.getTime(), instantPeriod.start.getTime()));
  const candidatePeriodEnd = new Date(Math.max(periodEnd.getTime(), instantPeriod.end.getTime()));
  const loads = await db.load.findMany({
    where: {
      orgId,
      driverId,
      status: "Delivered",
      // The double-pay guard: only pull loads NOT already settled on another
      // statement. A load is stamped settledOnSettlementId at finalize and
      // released (back to null) on void, so the unsettled pool is the query
      // filter itself — a settled load is invisible to the next run, no matter
      // how many times a statement is created (settle-from-the-unsettled-pool).
      settledOnSettlementId: null,
      ...directLoadTripExclusion(excludeTripOwned),
      AND: [
        {
          OR: [
            { compensation: { is: { allocationStatus: "Confirmed" } } },
            { financials: { isNot: null } },
          ],
        },
        loadEligibilityWindowWhere(
          eligibilityBasis,
          candidatePeriodStart,
          candidatePeriodEnd,
          instantPeriod.start,
          instantPeriod.end
        ),
      ],
    },
    select: {
      id: true,
      loadNumber: true,
      origin: true,
      destination: true,
      pickupDate: true,
      deliveryDate: true,
      createdAt: true,
      financials: { select: { driverPay: true } },
      compensation: { select: { driverPayCents: true, allocationStatus: true } },
    },
  });

  const eligibleLoads = loads.filter((load) => loadIsInEligibilityPeriod(
    load,
    eligibilityBasis,
    semanticPeriod,
    instantPeriod
  ));
  return sortSettlementLoadsOldestFirst(eligibleLoads, eligibilityBasis).map((l) => {
    const resolution = settlementBasisResolution({
      pickupDate: l.pickupDate,
      deliveryDate: l.deliveryDate,
      createdAt: l.createdAt,
    }, eligibilityBasis);
    return {
      loadId: l.id,
      label: `Load ${l.loadNumber ?? l.id} ${l.origin}→${l.destination}`,
      driverPay:
        l.compensation?.allocationStatus === "Confirmed"
          ? l.compensation.driverPayCents
          : (l.financials?.driverPay ?? 0),
      loadNumber: l.loadNumber,
      pickupDate: l.pickupDate,
      deliveryDate: l.deliveryDate,
      createdAt: l.createdAt,
      basisDate: resolution.date,
      basisSource: resolution.source,
      basisUsedFallback: resolution.usedFallback,
    };
  });
}

/**
 * Build the draft "load" lines for a period. Pure transform of the pay rows into
 * DraftLines; deductions/advances are appended by the caller from owner input.
 */
export function loadLinesFromPay(rows: Pick<LoadPayRow, "loadId" | "label" | "driverPay">[]): DraftLine[] {
  return rows.map((r) => ({
    kind: "load" as const,
    loadId: r.loadId,
    label: r.label,
    amountCents: r.driverPay,
  }));
}

/** Sum of the EARNING lines — the gross owed before deductions. */
export function grossPay(lines: Pick<DraftLine, "kind" | "amountCents">[]): Cents {
  return lines.filter((l) => isEarningKind(l.kind)).reduce((s, l) => s + l.amountCents, 0);
}

/** Sum of the non-waived withholding lines (deduction + advance + COD collected). */
export function totalWithheld(lines: Pick<DraftLine, "kind" | "amountCents" | "waived">[]): Cents {
  return lines
    .filter((l) => !isEarningKind(l.kind) && !l.waived)
    .reduce((s, l) => s + l.amountCents, 0);
}

/** Derived totals for a set of stored lines — never persisted, always computed
 *  so a statement reconciles to its lines (used by the settlements API for
 *  every read/write response shape). */
export function totalsFor(lines: { kind: string; amountCents: number; waivedAt?: Date | null }[]) {
  const typed = lines.map((l) => ({
    kind: l.kind as DraftLine["kind"],
    amountCents: l.amountCents,
    waived: l.waivedAt != null,
  }));
  return {
    grossPayCents: grossPay(typed),
    withheldCents: totalWithheld(typed),
    payableCents: computePayable(typed),
  };
}

// ─── Phase S stage 2 — plan-draw labeling + overshoot guard (pure logic) ─────

/** The plan fields the installment-label calc needs — a subset of DeductionPlan. */
export interface InstallmentPlan {
  installments: number;
  perInstallmentCents: Cents;
  appliedCents: Cents;
}

/**
 * How many draws a plan has completed, derived from appliedCents. Ceil (not
 * round): draws never exceed perInstallment except the FINAL one, so any
 * partially-applied state (a voided draw can leave appliedCents off the
 * uniform schedule) still counts as a completed draw rather than under-
 * counting. Capped at installments − 1 — while any balance remains, at least
 * one draw is still owed. Degenerate perInstallment (0) counts as "all but
 * the closing draw" so the plan closes in one.
 * SINGLE SOURCE for draw counting: nextDrawCents (statement.ts) and the
 * installment label both read this — they may never disagree.
 */
export function drawsCompleted(plan: InstallmentPlan): number {
  if (plan.perInstallmentCents <= 0) return plan.installments - 1;
  return Math.min(
    plan.installments - 1,
    Math.ceil(plan.appliedCents / plan.perInstallmentCents)
  );
}

/**
 * Which installment ordinal (1-based) the NEXT draw represents: draws
 * completed + 1, capped at `installments` by drawsCompleted's own cap — a
 * rounded-UP final draw still reports "N/N", never "N+1/N".
 */
export function installmentIndexFor(plan: InstallmentPlan): number {
  return drawsCompleted(plan) + 1;
}

/** "<description> (installment K/N)" — the label a plan-backed deduction line
 *  carries so a driver sees which draw of the amortization this statement is. */
export function installmentLabel(description: string, plan: InstallmentPlan): string {
  return `${description} (installment ${installmentIndexFor(plan)}/${plan.installments})`;
}

/**
 * Would applying `drawCents` to a plan push appliedCents PAST totalAmountCents?
 * The finalize invariant (appliedCents may never exceed totalAmountCents) reads
 * this: a stale draft whose plan advanced on another statement since drafting
 * would overshoot, and the finalize must FAIL rather than clamp. Exact-close
 * (applied + draw === total) is NOT an overshoot — that's the final installment.
 */
export function drawWouldOvershoot(
  plan: { totalAmountCents: Cents; appliedCents: Cents },
  drawCents: Cents
): boolean {
  return plan.appliedCents + drawCents > plan.totalAmountCents;
}
