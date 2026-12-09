/**
 * GET /api/qbo/expenses?from=YYYY-MM-DD&to=YYYY-MM-DD — the QBO operating-expense
 * summary for true net P&L (P2-5 read-back). Reads the read-only QboExpenseLine
 * cache (populated by the sync-qbo cron) and returns the expenses aggregated by
 * account and by Class over the requested range, EXCLUDING the Driver Pay account
 * (the TMS is the authority for driver pay; see getExpenseSummary) so a dashboard
 * combining TMS revenue + TMS driver pay + these expenses never double-counts.
 *
 * Auth: admin/accountant (owner bypasses) — the SAME gate as the billing/reports
 * surfaces (POST /api/reports/run), which this data joins into for net P&L. A
 * lower-privileged member can't curl the org's expense figures.
 *
 * Dormant: when QBO isn't configured (no app OAuth creds), returns
 * { configured:false } with an empty summary shape — the UI renders "connect QBO"
 * rather than erroring, mirroring the rest of the dormant-safe QBO surface.
 *
 * MONTH SNAPPING (adversarial-review FIX A, shared with /api/reports/pnl): the
 * cache has MONTH granularity — the interval-overlap read already returns whole
 * months for any range touching them — so the route makes that explicit by
 * snapping the requested window to firstDayOfMonthUTC(from)..lastDayOfMonthUTC(to)
 * and reporting the window it ACTUALLY used via effectiveFrom/effectiveTo
 * (YYYY-MM-DD). The card displays the effective window, never the raw picker
 * selection. The default (omitted params → current month) was already
 * whole-month, so its behavior is unchanged.
 *
 * Money stays integer CENTS on the wire; the client formats at the edge.
 * Dates parse as UTC day boundaries (date-utils convention: T00:00:00 / T23:59:59).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400, expenseSummaryQuerySchema } from "@/lib/validation";
import { isQboConfigured } from "@/lib/qbo/client";
import { getExpenseSummary, getExpenseCacheCoverage } from "@/lib/qbo/pnl-sync";
import { firstDayOfMonthUTC, lastDayOfMonthUTC, toDayStringUTC } from "@/lib/date-utils";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The empty summary shape returned when QBO is dormant (keeps the UI contract
 *  stable so the client renders the same fields whether or not QBO is connected).
 *  cacheCoverage is nulls when dormant — nothing was ever synced. effectiveFrom/
 *  effectiveTo are null too: the dormant gate answers before the query parses, so
 *  there is no window to report (the card renders nothing when unconfigured). */
const EMPTY_SUMMARY = {
  byAccount: [] as Array<{ accountName: string; amountCents: number }>,
  byClass: [] as Array<{ className: string | null; amountCents: number }>,
  totalCents: 0,
  driverPayExcludedCents: 0,
  freshestFetchAt: null as string | null,
  effectiveFrom: null as string | null,
  effectiveTo: null as string | null,
  cacheCoverage: {
    oldestPeriodStart: null as string | null,
    newestPeriodEnd: null as string | null,
  },
};

export async function GET(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;

  // Dormant gate FIRST (before any query parse/DB read): no QBO app creds → the
  // cache is never populated, so return the empty shape with configured:false.
  if (!isQboConfigured()) {
    return NextResponse.json({ configured: false, ...EMPTY_SUMMARY });
  }

  const params = new URL(request.url).searchParams;
  const parsed = parseOr400(expenseSummaryQuerySchema, {
    from: params.get("from") ?? undefined,
    to: params.get("to") ?? undefined,
  });
  if (parsed instanceof NextResponse) return parsed;

  // SNAP to whole months (FIX A): the cache is month-granular, so the window the
  // data actually covers is from's month-start → to's month-end. Omitted bounds
  // default to the current month (already whole — unchanged behavior).
  const now = new Date();
  const from = firstDayOfMonthUTC(
    parsed.from ? new Date(`${parsed.from}T00:00:00.000Z`) : now
  );
  const to = lastDayOfMonthUTC(
    parsed.to ? new Date(`${parsed.to}T00:00:00.000Z`) : now
  );
  const effectiveFrom = toDayStringUTC(from);
  const effectiveTo = toDayStringUTC(to);

  try {
    // The range summary + the org-wide coverage span. Coverage lets the UI
    // distinguish "not synced for this range" from a genuine zero (C-2), so it's
    // returned on every configured response regardless of whether the range is
    // empty. Two reads, both tenant-scoped (RLS) inside their own withOrg tx.
    const [summary, coverage] = await Promise.all([
      getExpenseSummary(org.orgId, from, to),
      getExpenseCacheCoverage(org.orgId),
    ]);
    return NextResponse.json({
      configured: true,
      ...summary,
      freshestFetchAt: summary.freshestFetchAt?.toISOString() ?? null,
      effectiveFrom,
      effectiveTo,
      cacheCoverage: {
        oldestPeriodStart: coverage.oldestPeriodStart?.toISOString() ?? null,
        newestPeriodEnd: coverage.newestPeriodEnd?.toISOString() ?? null,
      },
    });
  } catch (error) {
    captureError(error, { scope: "api.qbo.expenses.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to fetch expense summary" }, { status: 500 });
  }
}
