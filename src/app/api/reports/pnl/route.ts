/**
 * GET /api/reports/pnl?from=YYYY-MM-DD&to=YYYY-MM-DD — TRUE NET P&L (P-C.2).
 *
 * Composes the two sides of the org's operating picture over one date range:
 *   - TMS-authoritative REVENUE + DRIVER PAY (src/lib/revenue-summary.ts), at
 *     the execution grain: direct Loads plus completed Trips exactly once.
 *   - QBO operating EXPENSES (src/lib/qbo/pnl-sync.ts getExpenseSummary), which
 *     ALREADY excludes the Driver Pay account so it's never double-counted — the
 *     excluded amount is surfaced (driverPayExcludedCents) for transparency.
 *
 *   trueNetCents = contributionCents − qboExpenseCents
 *
 * A completed Trip without confirmed Trip pay keeps its exact gross revenue but
 * makes contribution and true net UNKNOWN. Unknown is never converted to $0;
 * tripPayCoverage tells the client why the route returns null net fields.
 *
 * MONTH SNAPPING (adversarial-review FIX A — money correctness): the QBO expense
 * cache has MONTH granularity (whole-month periods, interval-overlap reads), so a
 * day-precise revenue window composed with month-overlap expenses would subtract
 * a full month's expenses from a partial month's revenue — materially wrong in
 * magnitude and often sign (e.g. "this week" bearing 4 weeks of expenses). The
 * route therefore SNAPS the requested window to whole months BEFORE both reads:
 * effFrom = firstDayOfMonthUTC(from), effTo = lastDayOfMonthUTC(to) — revenue and
 * expenses then cover the IDENTICAL whole-month span. The response reports what
 * was actually used via effectiveFrom/effectiveTo (YYYY-MM-DD); the cards display
 * that, never the raw picker selection.
 *
 * EXPENSE COVERAGE (FIX B): even month-snapped, a window can include months the
 * cron never synced — getExpenseSummary would return $0 for them and trueNet
 * would silently overstate. The route counts DISTINCT cached months intersecting
 * the effective window vs monthSpanUTC and grades expenseCoverage
 * "full" | "partial" | "none" so the card can refuse ("none") or warn ("partial")
 * instead of presenting a fake exact figure — server-computed, not display-only
 * (C-2 spirit).
 *
 * All money is integer CENTS; the subtraction is plain integer arithmetic (no
 * float). The client formats at the edge.
 *
 * Auth: admin/accountant (owner bypasses) — the SAME billing-surface gate as
 * /api/qbo/expenses and /api/reports/run, since this joins both.
 *
 * Dormant-aware: when QBO isn't configured the expense side is empty, coverage is
 * "none", and cacheCoverage is nulls; the response still returns the TMS
 * revenue/net (meaningful on their own) with configured:false so the card can
 * decide not to render (no QBO = no true net).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400, expenseSummaryQuerySchema } from "@/lib/validation";
import { isQboConfigured } from "@/lib/qbo/client";
import {
  getExpenseSummary,
  getExpenseCacheCoverage,
  countExpenseMonthsCovered,
} from "@/lib/qbo/pnl-sync";
import { getRevenueSummary } from "@/lib/revenue-summary";
import {
  firstDayOfMonthUTC,
  lastDayOfMonthUTC,
  monthSpanUTC,
  toDayStringUTC,
} from "@/lib/date-utils";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type ExpenseCoverageGrade = "full" | "partial" | "none";

export async function GET(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;

  const params = new URL(request.url).searchParams;
  const parsed = parseOr400(expenseSummaryQuerySchema, {
    from: params.get("from") ?? undefined,
    to: params.get("to") ?? undefined,
  });
  if (parsed instanceof NextResponse) return parsed;

  // SNAP to whole months (FIX A): the effective window is the first instant of
  // from's month → the last instant of to's month. An omitted bound defaults to
  // the current month (which is already whole-month — the pre-fix behavior for
  // the default view is unchanged). Revenue and expenses BOTH read this window.
  const now = new Date();
  const from = firstDayOfMonthUTC(parsed.from ? new Date(`${parsed.from}T00:00:00.000Z`) : now);
  const to = lastDayOfMonthUTC(parsed.to ? new Date(`${parsed.to}T00:00:00.000Z`) : now);
  const effectiveFrom = toDayStringUTC(from);
  const effectiveTo = toDayStringUTC(to);
  const totalMonths = monthSpanUTC(from, to);

  try {
    const revenue = await getRevenueSummary(org.orgId, from, to);
    const tripPayCoverage = {
      complete: revenue.contributionComplete,
      tripCount: revenue.tripCount,
      confirmedTripCount: revenue.confirmedTripCount,
      incompleteTripCount: revenue.incompleteTripCount,
    };

    // Dormant QBO: no expense cache. Return the TMS side with configured:false and
    // zeroed expenses/coverage — trueNet then equals the TMS net (revenue−driverPay),
    // which the caller (the card) uses to decide NOT to render (no QBO = no true net).
    if (!isQboConfigured()) {
      return NextResponse.json({
        configured: false,
        effectiveFrom,
        effectiveTo,
        revenueCents: revenue.grossCents,
        driverPayCents: revenue.driverPayCents,
        tmsNetCents: revenue.contributionComplete ? revenue.netCents : null,
        qboExpenseCents: 0,
        driverPayExcludedCents: 0,
        trueNetCents: revenue.contributionComplete ? revenue.netCents : null,
        tripPayCoverage,
        expenseCoverage: "none" satisfies ExpenseCoverageGrade,
        expenseCoveredMonths: 0,
        expenseTotalMonths: totalMonths,
        cacheCoverage: { oldestPeriodStart: null, newestPeriodEnd: null },
      });
    }

    const [expenses, coverage, coveredMonths] = await Promise.all([
      getExpenseSummary(org.orgId, from, to),
      getExpenseCacheCoverage(org.orgId),
      countExpenseMonthsCovered(org.orgId, from, to),
    ]);

    // Grade the expense-cache coverage of the effective window (FIX B): every
    // month synced → full; some → partial (card warns); none → none (card refuses
    // to present a fake true net).
    const expenseCoverage: ExpenseCoverageGrade =
      coveredMonths === 0 ? "none" : coveredMonths >= totalMonths ? "full" : "partial";

    // Integer-cents arithmetic only. getExpenseSummary.totalCents ALREADY excludes
    // the Driver Pay account (TMS-authoritative), so subtracting revenue driverPay
    // AND qboExpense here does NOT double-subtract driver pay.
    const trueNetCents = revenue.contributionComplete
      ? revenue.netCents - expenses.totalCents
      : null;

    return NextResponse.json({
      configured: true,
      effectiveFrom,
      effectiveTo,
      revenueCents: revenue.grossCents,
      driverPayCents: revenue.driverPayCents,
      tmsNetCents: revenue.contributionComplete ? revenue.netCents : null,
      qboExpenseCents: expenses.totalCents,
      driverPayExcludedCents: expenses.driverPayExcludedCents,
      trueNetCents,
      tripPayCoverage,
      expenseCoverage,
      expenseCoveredMonths: coveredMonths,
      expenseTotalMonths: totalMonths,
      cacheCoverage: {
        oldestPeriodStart: coverage.oldestPeriodStart?.toISOString() ?? null,
        newestPeriodEnd: coverage.newestPeriodEnd?.toISOString() ?? null,
      },
    });
  } catch (error) {
    captureError(error, { scope: "api.reports.pnl.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to compute P&L" }, { status: 500 });
  }
}
