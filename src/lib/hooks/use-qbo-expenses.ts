"use client";

/**
 * TanStack Query data layer for the QBO operating-expenses card (P2-5, Reports
 * page). CLIENT-SAFE ONLY (defect class C-8): this file must import NOTHING
 * from src/lib/qbo/* or any other server module (those pull in withOrg →
 * db/pg and break the client bundle with "Can't resolve 'dns'/'fs'" —
 * tsc/vitest stay green, only `npm run build` catches it). The response shape
 * below is hand-mirrored from the GET /api/qbo/expenses route (which itself
 * reads src/lib/qbo/pnl-sync.ts's getExpenseSummary) — NOT imported from
 * there — with the freshestFetchAt Date field retyped as `string | null`
 * since it crosses the wire as JSON.
 *
 * Same house pattern as use-qbo-health.ts: every read routes through
 * requestJson (res.ok enforced → thrown Error, so useQuery's error state
 * always fires). Read-only surface — no mutations, so no cache invalidation
 * concern (C-4 doesn't apply here).
 */
import { useQuery } from "@tanstack/react-query";
import { requestJson } from "./request-json";

// ---------------------------------------------------------------------------
// Read shapes — mirror GET /api/qbo/expenses. Money is integer CENTS on the
// wire; format at the render edge only (formatUSD).
// ---------------------------------------------------------------------------

export interface QboExpenseAccountRow {
  accountName: string;
  amountCents: number;
}

export interface QboExpenseClassRow {
  /** null = QBO transaction had no Class assigned ("Unclassified" at render). */
  className: string | null;
  amountCents: number;
}

/** The org-wide span the QBO expense cache covers (P-C.2), regardless of the
 *  requested range. Both null when nothing has ever synced (empty cache or a
 *  dormant org). Lets the card tell "not synced for this range" apart from a
 *  genuine zero. ISO timestamps on the wire. */
export interface QboExpenseCacheCoverage {
  oldestPeriodStart: string | null;
  newestPeriodEnd: string | null;
}

/** GET /api/qbo/expenses response. `configured:false` = dormant org (no app
 *  OAuth creds) — byAccount/byClass are always [] and the totals 0 in that
 *  case. `freshestFetchAt` is the most recent cron sync timestamp (ISO), or
 *  null if the cache has never been populated. `cacheCoverage` is the org-wide
 *  synced span (nulls when the cache is empty). `effectiveFrom`/`effectiveTo`
 *  (YYYY-MM-DD) are the MONTH-SNAPPED window the server actually summed — the
 *  cache is month-granular, so a mid-month selection widens to whole months;
 *  the card must display THIS window, not the raw picker range. Null only on
 *  the dormant shape (the card renders nothing then). */
export interface QboExpenseSummary {
  configured: boolean;
  byAccount: QboExpenseAccountRow[];
  byClass: QboExpenseClassRow[];
  totalCents: number;
  driverPayExcludedCents: number;
  freshestFetchAt: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  cacheCoverage: QboExpenseCacheCoverage;
}

// ---------------------------------------------------------------------------
// Query key — includes the (optional) range so distinct from/to combinations
// cache independently; omitted params collapse to the same key segment
// ("default") so the common no-args call (current month) shares one cache
// entry across callers.
// ---------------------------------------------------------------------------

export function qboExpensesKey(from?: string, to?: string) {
  return ["qbo-expenses", from ?? "default", to ?? "default"] as const;
}

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

/** useQboExpenses — GET /api/qbo/expenses[?from=&to=]. Omit both args for the
 *  server's default (current UTC month). No initData: a dormant/zero-expense
 *  org is the common case and the card renders nothing for it (zero-noise),
 *  so there's no "$0.00 flash" risk this needs to guard against — same
 *  reasoning as useQboSyncHealth. */
export function useQboExpenses(from?: string, to?: string) {
  return useQuery<QboExpenseSummary>({
    queryKey: qboExpensesKey(from, to),
    queryFn: () => {
      const params = new URLSearchParams();
      if (from) params.set("from", from);
      if (to) params.set("to", to);
      const qs = params.toString();
      return requestJson<QboExpenseSummary>(
        `/api/qbo/expenses${qs ? `?${qs}` : ""}`
      );
    },
  });
}
