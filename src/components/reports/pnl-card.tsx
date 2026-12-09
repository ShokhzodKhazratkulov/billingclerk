"use client";

import Link from "next/link";
import { Separator } from "@/components/kit/separator";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { type PresetRange } from "@/components/kit/date-picker";
import { formatUSD } from "@/lib/money";
import { formatDateUTC, formatMonthRange } from "@/lib/date-utils";
import { cn } from "@/lib/utils";
import { useProfitAndLoss } from "@/lib/hooks/use-pnl";

export interface PnlCardProps {
  /** The selected range (date-day strings), SHARED with the expenses card via the
   *  page so both surfaces window the same period. */
  range: PresetRange;
}

/** A "Mon D, YYYY" label for an ISO cache-coverage boundary (UTC — agrees with
 *  the app's date authority; same local helper as qbo-expenses-card.tsx). */
function coverageLabel(iso: string | null): string {
  return iso ? formatDateUTC(iso, { month: "short", day: "numeric", year: "numeric" }) : "—";
}

/**
 * True net P&L card (P-C.2). Fuses TMS revenue + TMS driver pay with QBO
 * operating expenses over the shared range:
 *
 *   Revenue (TMS)               $X
 *   Driver pay (TMS)          − $Y
 *   Operating expenses (QBO)  − $Z
 *   ─────────────────────────────
 *   True net                    $N
 *
 * PERIOD (FIX A): the card labels the EFFECTIVE month-snapped window the server
 * computed over (effectiveFrom/effectiveTo), never the raw picker days — the QBO
 * expense side is month-granular, so the server widens any selection to whole
 * months and both sides of the subtraction cover exactly that span.
 *
 * COVERAGE HONESTY (FIX B, server-graded): expenseCoverage
 *   - "none"    → NO P&L rows; the same "not synced for this period" state the
 *                 expenses card shows. A $0-expense "true net" for an unsynced
 *                 period would just repeat the TMS net and mislead.
 *   - "partial" → P&L renders WITH a visible warning: expenses are missing for
 *                 N of M months, so true net is overstated.
 *   - "full"    → normal.
 *
 * ZERO-NOISE GATE: renders ONLY when QBO expense data EXISTS for the org
 * (configured && cacheCoverage non-null). Without QBO expenses "true net" would
 * just repeat the TMS netProfit — the card hides itself entirely (the
 * dashboard/reports already show TMS net). All money is integer cents; formatUSD
 * at the edge only.
 */
export function PnlCard({ range }: PnlCardProps) {
  const { data, isLoading, error, refetch } = useProfitAndLoss(range.from, range.to);

  if (isLoading) return <BlockSkeleton className="h-40" />;
  if (error) return <QueryError message={error.message} onRetry={() => refetch()} />;
  if (!data) return null;

  const {
    configured,
    effectiveFrom,
    effectiveTo,
    revenueCents,
    driverPayCents,
    qboExpenseCents,
    driverPayExcludedCents,
    trueNetCents,
    tripPayCoverage,
    expenseCoverage,
    expenseCoveredMonths,
    expenseTotalMonths,
    cacheCoverage,
  } = data;

  // Zero-noise gate: no QBO expense data → no true-net card (it would just repeat
  // the TMS net). Mirrors the expenses card's "has any cache" check.
  const hasAnyCache = Boolean(cacheCoverage.oldestPeriodStart && cacheCoverage.newestPeriodEnd);
  if (!configured || !hasAnyCache) return null;

  const periodLabel = formatMonthRange(effectiveFrom, effectiveTo);

  // A completed Trip without confirmed pay has exact gross but unknown
  // contribution. Refuse the entire net calculation instead of rendering its
  // known subset as though it covered the period.
  if (!tripPayCoverage.complete) {
    return (
      <div className="space-y-2 p-6 bg-card rounded-xl border text-left">
        <h4 className="text-sm font-bold text-foreground">True net P&amp;L</h4>
        <p className="text-xs text-muted-foreground">{periodLabel}</p>
        <p className="text-sm text-muted-foreground">
          Driver pay is not confirmed for {tripPayCoverage.incompleteTripCount} completed Trip
          {tripPayCoverage.incompleteTripCount === 1 ? "" : "s"}. Gross revenue is exact, but
          contribution and true net cannot be computed yet.
        </p>
        <Link className="inline-flex text-sm font-semibold text-primary hover:underline" href="/trips?status=Completed">
          Review completed Trips
        </Link>
      </div>
    );
  }

  // FIX B "none": the selected period has NO synced expense months — presenting a
  // "true net" with $0 expenses would contradict the adjacent expenses card's
  // "not synced" message. Same honest state instead of a fake figure.
  if (expenseCoverage === "none") {
    return (
      <div className="space-y-2 p-6 bg-card rounded-xl border text-left">
        <h4 className="text-sm font-bold text-foreground">True net P&amp;L</h4>
        <p className="text-xs text-muted-foreground">{periodLabel}</p>
        <p className="text-sm text-muted-foreground">
          No QuickBooks expenses synced for this period (synced:{" "}
          {coverageLabel(cacheCoverage.oldestPeriodStart)}–{coverageLabel(cacheCoverage.newestPeriodEnd)}).
          True net can&apos;t be computed without them.
        </p>
      </div>
    );
  }

  const missingMonths = expenseTotalMonths - expenseCoveredMonths;

  return (
    <div className="space-y-2 p-6 bg-card rounded-xl border text-left">
      <div>
        <h4 className="text-sm font-bold text-foreground">True net P&amp;L</h4>
        {/* FIX A: the EFFECTIVE month window the figures cover, not the raw pick. */}
        <p className="text-xs text-muted-foreground mt-1">{periodLabel}</p>
      </div>

      <div className="pt-1">
        <Row label="Revenue (TMS)" cents={revenueCents} />
        <Row label="Driver pay (TMS)" cents={-driverPayCents} />
        <Row label="Operating expenses (QuickBooks)" cents={-qboExpenseCents} />
      </div>

      <Separator />

      <div className="flex items-center justify-between gap-3 text-sm font-bold">
        <span className="text-foreground">True net</span>
        <span className={cn("tabular-nums", trueNetCents! < 0 ? "text-destructive" : "text-foreground")}>
          {formatUSD(trueNetCents!)}
        </span>
      </div>

      {/* FIX B "partial": some months in the window were never synced — their
          expenses read as $0, so true net is overstated. Say so, visibly. */}
      {expenseCoverage === "partial" && (
        <p className="text-xs text-warning pt-1">
          QuickBooks expenses missing for {missingMonths} of {expenseTotalMonths} month
          {expenseTotalMonths === 1 ? "" : "s"} in this period — true net is overstated.
        </p>
      )}

      {driverPayExcludedCents !== 0 && (
        <p className="text-xs text-muted-foreground pt-1">
          Driver pay of {formatUSD(driverPayExcludedCents)} tracked in QuickBooks is excluded from
          operating expenses — the TMS driver-pay figure above is the authority (no double-count).
        </p>
      )}
    </div>
  );
}

/** One P&L line. Negative cents render as "− $X" (a deduction) in muted color. */
function Row({ label, cents }: { label: string; cents: number }) {
  const negative = cents < 0;
  return (
    <div className="flex items-center justify-between gap-3 py-1.5 text-sm">
      <span className="text-muted-foreground truncate">{label}</span>
      <span className="tabular-nums text-foreground shrink-0">
        {negative ? "− " : ""}
        {formatUSD(Math.abs(cents))}
      </span>
    </div>
  );
}
