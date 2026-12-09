/**
 * Revenue + contribution time series for the dashboard chart.
 *
 * GET /api/analytics/revenue
 * Returns the last 12 calendar months, oldest → newest. `week` remains the
 * legacy client key, but its value is now a month label (for example Jan '26).
 * Gross is exact; contribution is null for any month containing a completed
 * Trip whose Trip-level pay has not yet been confirmed.
 *
 * Auth: requireOrgSession (a logged-in dashboard user), NOT the cron secret —
 * this is read by the browser, not a scheduler.
 *
 * RLS (P3): Load + Financials are RLS-governed. Prod runs as the rls_app role
 * (NOBYPASSRLS), so a bare-prisma read with no `app.current_org` GUC matches 0
 * rows (deny-by-default). The read MUST run inside withOrg(org.orgId, tx => …),
 * which sets the GUC for that connection — the tx is load-bearing, not optional.
 *
 * Money is integer CENTS in the DB (money.ts); we convert to dollars for the
 * chart via toDollars() at the very edge, after summing in cents so nothing
 * drifts.
 *
 * Month math is UTC throughout so the chart cannot shift a bucket across local
 * time zones.
 */
import { NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { MoneyError, toDollars } from "@/lib/money";
import { captureError } from "@/lib/observe";
import { dayNumberUTC } from "@/lib/date-utils";
import { getRevenueEvents } from "@/lib/revenue-summary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Trend spans the last MONTHS calendar months (was a rolling 8 WEEKS, which on the
// full imported history plotted only ~1/3 of revenue and silently read as all-time).
// Monthly buckets over a year cover the whole loadboard period (Dec 2025 → now).
const MONTHS = 12;

/** First-of-month (UTC midnight) for the month containing d — the month bucket key. */
function firstOfMonthUTC(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

// dayNumberUTC moved to the shared date-utils (one authority for the cron, the
// AR chip, reports, and these revenue buckets) — imported above. Reused here as
// each month bucket's stable integer key (the 1st's day-number).

/** "MMM 'YY" label for a month (UTC), e.g. "Jan '26". */
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function monthLabel(first: Date): string {
  return `${MON[first.getUTCMonth()]} '${String(first.getUTCFullYear()).slice(2)}`;
}

function addCents(total: number, value: number, label: string): number {
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(value)) {
    throw new MoneyError(`${label} must use safe integer cents`);
  }
  const next = total + value;
  if (!Number.isSafeInteger(next)) throw new MoneyError(`${label} exceeds safe integer cents`);
  return next;
}

export async function GET() {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org; // 401 / 403 short-circuit

  try {
    const now = new Date();

    // Window start = the 1st of the month MONTHS-1 months back, so the series spans
    // exactly MONTHS calendar months ending with the current (in-progress) month.
    const windowStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (MONTHS - 1), 1));

    // Pre-seed MONTHS zeroed buckets keyed by the 1st's day-number, so months with
    // no loads still appear as flat points (no gaps in the chart line).
    const buckets = new Map<
      number,
      { first: Date; grossCents: number; contributionCents: number; incompleteTripCount: number }
    >();
    for (let i = 0; i < MONTHS; i++) {
      const first = new Date(Date.UTC(windowStart.getUTCFullYear(), windowStart.getUTCMonth() + i, 1));
      buckets.set(dayNumberUTC(first), {
        first,
        grossCents: 0,
        contributionCents: 0,
        incompleteTripCount: 0,
      });
    }

    // ONE tenant-governed read creates an event ledger at the correct execution
    // grain: one event per direct Load, one event per completed Trip. Trip child
    // Loads never leak their legacy per-load pay/net into this chart.
    const revenue = await getRevenueEvents(org.orgId, windowStart, now);

    for (const event of revenue.events) {
      const key = dayNumberUTC(firstOfMonthUTC(event.earnedAt));
      const bucket = buckets.get(key);
      if (!bucket) continue; // outside the window (shouldn't happen given the filter)
      bucket.grossCents = addCents(bucket.grossCents, event.grossCents, "Revenue trend gross");
      if (event.contributionCents === null) {
        bucket.incompleteTripCount += 1;
      } else {
        bucket.contributionCents = addCents(
          bucket.contributionCents,
          event.contributionCents,
          "Revenue trend contribution"
        );
      }
    }

    // Emit oldest → newest. Convert cents → dollars only at the edge. The `week`
    // field name is kept (the chart's X-axis binds to it) but now carries a month
    // label ("Jan '26").
    const series = Array.from(buckets.values())
      .sort((a, b) => a.first.getTime() - b.first.getTime())
      .map((b) => ({
        week: monthLabel(b.first),
        grossDollars: toDollars(b.grossCents),
        // Unknown is never zero. A completed Trip with no confirmed pay makes
        // that month's contribution unavailable while gross remains exact.
        netDollars: b.incompleteTripCount === 0 ? toDollars(b.contributionCents) : null,
        contributionComplete: b.incompleteTripCount === 0,
        incompleteTripCount: b.incompleteTripCount,
      }));

    return NextResponse.json({
      series,
      coverage: {
        directLoadCount: revenue.directLoadCount,
        tripCount: revenue.tripCount,
        confirmedTripCount: revenue.confirmedTripCount,
        incompleteTripCount: revenue.incompleteTripCount,
        contributionComplete: revenue.incompleteTripCount === 0,
      },
    });
  } catch (error) {
    captureError(error, { scope: "api.analytics.revenue.GET" });
    return NextResponse.json(
      { error: "Failed to load revenue trend" },
      { status: 500 }
    );
  }
}
