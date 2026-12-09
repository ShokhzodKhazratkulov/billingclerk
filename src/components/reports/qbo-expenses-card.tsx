"use client";

import { Separator } from "@/components/kit/separator";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { DateRangePicker, type PresetRange } from "@/components/kit/date-picker";
import { formatUSD } from "@/lib/money";
import { formatDateUTC, formatMonthRange } from "@/lib/date-utils";
import { useQboExpenses, type QboExpenseAccountRow } from "@/lib/hooks/use-qbo-expenses";

/** Relative time, matching the ops-chip style ("3d ago") used by qbo-section.tsx
 *  (relativeTime there is module-private, not exported — this is a local copy
 *  kept in sync by comment, same pattern as use-qbo-health.ts's
 *  useInvalidatingMutation note). */
function relativeTime(iso: string): string {
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

/** Sort byAccount/byClass rows desc by amount — client-side, since the server
 *  doesn't guarantee an order. */
function sortDesc<T extends { amountCents: number }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => b.amountCents - a.amountCents);
}

/** A "Mon D, YYYY" label for an ISO cache-coverage boundary (UTC — agrees with
 *  the app's date authority). */
function coverageLabel(iso: string | null): string {
  return iso ? formatDateUTC(iso, { month: "short", day: "numeric", year: "numeric" }) : "—";
}

export interface QboExpensesCardProps {
  /** The selected range (date-day strings). Controlled by the page so this card
   *  and the P&L card share ONE picker's state. */
  range: PresetRange;
  onRangeChange: (range: PresetRange) => void;
}

/**
 * Operating expenses (QuickBooks) card — P2-5 + P-C.2, Reports page. Read-only
 * summary of the org's QBO-tracked operating expenses (byAccount + byClass) over
 * the SELECTED range, joined visually against the TMS's own revenue/driver-pay
 * reporting so the user gets a true net-P&L picture without leaving BillingClerk.
 *
 * RANGE (P-C.2): a DateRangePicker (the existing, previously-unused primitive)
 * governs the range; the page lifts the range state so the P&L card windows the
 * same period. Default = current month (the page seeds it).
 *
 * ZERO-NOISE vs HONEST-EMPTY (P-C.2, closes the C-2 ambiguity the map flagged):
 *   - Dormant org (not configured) OR the cache is completely empty (no coverage
 *     at all) → render NOTHING (the page is dense; a "$0.00" card is noise). The
 *     picker isn't shown either — there's nothing to range over.
 *   - Cache exists, this range returns rows → the normal card (with the picker).
 *   - Cache exists but this range is empty AND falls OUTSIDE coverage → render the
 *     card + picker + "No QuickBooks data synced for this range (synced: …)". A
 *     user who actively picked a range deserves an explicit answer, not a
 *     disappearing card.
 *   - Cache exists, range is INSIDE coverage, genuinely zero → show "$0.00 for
 *     this range" (an interactive query deserves an answer).
 */
export function QboExpensesCard({ range, onRangeChange }: QboExpensesCardProps) {
  const { data, isLoading, error, refetch } = useQboExpenses(range.from, range.to);

  if (isLoading) {
    return <BlockSkeleton className="h-48" />;
  }

  if (error) {
    return <QueryError message={error.message} onRetry={() => refetch()} />;
  }

  if (!data) return null;

  const { configured, byAccount, byClass, totalCents, driverPayExcludedCents, freshestFetchAt, cacheCoverage } = data;

  // Dormant org OR nothing ever synced (no coverage at all): no card, no picker —
  // there's nothing to range over. (`<= 0` on the excluded gate preserves the
  // original F-D rule: a period whose only data is a driver-pay CREDIT is empty.)
  const hasAnyCache = Boolean(cacheCoverage.oldestPeriodStart && cacheCoverage.newestPeriodEnd);
  if (!configured) return null;
  if (!hasAnyCache) return null;

  // The EFFECTIVE (server-snapped) whole-month window the figures actually cover
  // (FIX A) — this, not the raw picker selection, is what the card labels. The
  // ?? fallbacks are unreachable on the configured path (the server always sets
  // them) but keep the types honest against the dormant-null shape.
  const effFrom = data.effectiveFrom ?? range.from;
  const effTo = data.effectiveTo ?? range.to;

  // Does the EFFECTIVE window fall outside the synced coverage span? Compare its
  // day-strings against the coverage boundaries (both reduced to the UTC day).
  // Effective end before coverage start, or effective start after coverage end →
  // the period is outside what's ever been synced.
  const covStart = cacheCoverage.oldestPeriodStart!.slice(0, 10);
  const covEnd = cacheCoverage.newestPeriodEnd!.slice(0, 10);
  const rangeOutsideCoverage = effTo < covStart || effFrom > covEnd;

  const isEmptyRange = byAccount.length === 0 && driverPayExcludedCents <= 0;

  const sortedAccounts = sortDesc(byAccount);
  const sortedClasses = sortDesc(byClass);

  return (
    <div className="space-y-3 p-6 bg-card rounded-xl border text-left">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <h4 className="text-sm font-bold text-foreground">Operating expenses · QuickBooks</h4>
          {/* FIX A: label the EFFECTIVE month-snapped window the server summed
              ("Jan 2026" / "Jan–Mar 2026"), never the raw picker days — QBO
              expenses are month-granular, so a mid-month pick covers the whole
              month(s) and the label must say so. */}
          <p className="text-xs text-muted-foreground mt-1">
            {formatMonthRange(effFrom, effTo)}
            {freshestFetchAt && <> · synced {relativeTime(freshestFetchAt)}</>}
          </p>
        </div>
        <DateRangePicker
          value={range}
          onChange={(v) => v && onRangeChange(v)}
          ariaLabel="Expense date range"
          allowClear={false}
        />
      </div>

      {isEmptyRange ? (
        // Honest empty state — the C-2 fix. Outside coverage → "not synced for
        // this period" with the synced span; inside coverage → a genuine "$0.00".
        <p className="text-sm text-muted-foreground">
          {rangeOutsideCoverage ? (
            <>
              No QuickBooks data synced for this period (synced: {coverageLabel(cacheCoverage.oldestPeriodStart)}–
              {coverageLabel(cacheCoverage.newestPeriodEnd)}).
            </>
          ) : (
            <>No operating expenses recorded in QuickBooks for this period ({formatUSD(0)}).</>
          )}
        </p>
      ) : (
        <>
          {sortedAccounts.length > 0 && (
            <div>
              {sortedAccounts.map((row: QboExpenseAccountRow) => (
                <div
                  key={row.accountName}
                  className="flex items-center justify-between gap-3 py-1.5 text-sm"
                >
                  <span className="text-foreground truncate">{row.accountName}</span>
                  <span className="tabular-nums text-foreground shrink-0">{formatUSD(row.amountCents)}</span>
                </div>
              ))}
            </div>
          )}

          <Separator />

          <div className="flex items-center justify-between gap-3 text-sm font-bold">
            <span className="text-foreground">Total</span>
            <span className="tabular-nums text-foreground">{formatUSD(totalCents)}</span>
          </div>

          {sortedClasses.length > 0 && (
            <div className="pt-2">
              <h5 className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground mb-1">
                By class
              </h5>
              <div>
                {sortedClasses.map((row, i) => (
                  <div
                    key={`${row.className ?? "unclassified"}-${i}`}
                    className="flex items-center justify-between gap-3 py-1.5 text-sm"
                  >
                    <span className="text-muted-foreground truncate">{row.className ?? "Unclassified"}</span>
                    <span className="tabular-nums text-muted-foreground shrink-0">{formatUSD(row.amountCents)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* F-D: `!== 0` (not `> 0`) so a negative excluded amount — a net driver-pay
              credit in QBO — is still explained rather than silently dropped when the
              card renders for its account rows. */}
          {driverPayExcludedCents !== 0 && (
            <p className="text-xs text-muted-foreground pt-1">
              Driver pay of {formatUSD(driverPayExcludedCents)} tracked in QuickBooks is excluded
              here — the TMS is the authority for driver pay.
            </p>
          )}
        </>
      )}
    </div>
  );
}
