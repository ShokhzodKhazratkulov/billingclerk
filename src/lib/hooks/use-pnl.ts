"use client";

/**
 * TanStack Query data layer for the true-net-P&L card (P-C.2, Reports page).
 * CLIENT-SAFE ONLY (defect class C-8): imports NOTHING from src/lib/qbo/*,
 * src/lib/revenue-summary.ts, or any server module (those pull in withOrg →
 * db/pg and break the client bundle). The response shape below is hand-mirrored
 * from GET /api/reports/pnl — NOT imported — with Date fields retyped as
 * `string | null` since they cross the wire as JSON. Same house pattern as
 * use-qbo-expenses.ts. Read-only surface — no mutations (C-4 N/A).
 */
import { useQuery } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import { pnlKeyRoot } from "./operational-analytics-keys";

/** GET /api/reports/pnl response. Money is integer CENTS on the wire; format at
 *  the render edge (formatUSD). `configured:false` = dormant QBO (no expense
 *  side) — the card hides itself in that case. `cacheCoverage` mirrors the
 *  expenses endpoint's org-wide synced span (nulls when the cache is empty).
 *
 *  `effectiveFrom`/`effectiveTo` (YYYY-MM-DD): the MONTH-SNAPPED window the
 *  server actually computed over — QBO expenses are month-granular, so the
 *  route widens any selection to whole months and reports what it used; the
 *  card displays THIS window, never the raw picker range.
 *
 *  `expenseCoverage` grades how much of that window the expense cache has:
 *  "full" (every month synced), "partial" (some months missing → the card must
 *  warn: trueNet overstates), "none" (no month synced → the card must NOT
 *  present a true-net figure). Counts are surfaced for the warning copy.
 *
 *  `tripPayCoverage.complete:false` means gross revenue is exact, but at least
 *  one completed Trip has no confirmed driver pay. In that state both net fields
 *  are null by contract; the client must refuse to invent a contribution. */
export interface PnlSummary {
  configured: boolean;
  effectiveFrom: string;
  effectiveTo: string;
  revenueCents: number;
  driverPayCents: number;
  tmsNetCents: number | null;
  qboExpenseCents: number;
  driverPayExcludedCents: number;
  trueNetCents: number | null;
  tripPayCoverage: {
    complete: boolean;
    tripCount: number;
    confirmedTripCount: number;
    incompleteTripCount: number;
  };
  expenseCoverage: "full" | "partial" | "none";
  expenseCoveredMonths: number;
  expenseTotalMonths: number;
  cacheCoverage: {
    oldestPeriodStart: string | null;
    newestPeriodEnd: string | null;
  };
}

/** Query key includes the (optional) range so distinct from/to combinations
 *  cache independently; omitted params collapse to "default" (current month). */
export function pnlKey(from?: string, to?: string) {
  return [...pnlKeyRoot, from ?? "default", to ?? "default"] as const;
}

/** useProfitAndLoss — GET /api/reports/pnl[?from=&to=]. Omit both args for the
 *  server's default (current UTC month). No initData: the card renders nothing
 *  for a dormant org (zero-noise), so there's no "$0.00 flash" to guard. */
export function useProfitAndLoss(from?: string, to?: string) {
  return useQuery<PnlSummary>({
    queryKey: pnlKey(from, to),
    queryFn: () => {
      const params = new URLSearchParams();
      if (from) params.set("from", from);
      if (to) params.set("to", to);
      const qs = params.toString();
      return requestJson<PnlSummary>(`/api/reports/pnl${qs ? `?${qs}` : ""}`);
    },
  });
}
