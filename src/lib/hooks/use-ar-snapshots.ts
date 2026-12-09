"use client";

/**
 * TanStack Query data layer for the AR aging history card (Phase C, Reports page).
 * CLIENT-SAFE ONLY (defect class C-8): imports NOTHING from a server module (db /
 * with-org / dashboard-metrics-server-consumers) — those pull in pg and break the
 * client bundle with "Can't resolve 'dns'/'fs'". The response shape below is
 * hand-mirrored from GET /api/ar-snapshots (NOT imported from it), with the Date
 * fields retyped as `string` since they cross the wire as ISO JSON.
 *
 * Same house pattern as use-qbo-expenses.ts: reads route through requestJson
 * (res.ok enforced → thrown Error, so useQuery's error state always fires).
 * Read-only surface — no mutations (C-4 doesn't apply).
 */
import { useQuery } from "@tanstack/react-query";
import { requestJson } from "./request-json";

/** One AR aging snapshot row (GET /api/ar-snapshots). Money is integer CENTS on
 *  the wire; format at the render edge only (formatUSD). monthKey/asOf/createdAt
 *  are ISO strings. */
export interface ArSnapshotRow {
  id: string;
  /** First day (ISO) of the closed month this snapshot reports. */
  monthKey: string;
  /** ISO capture instant. */
  asOf: string;
  currentCents: number;
  d31_60Cents: number;
  d61_90Cents: number;
  d90plusCents: number;
  overdueCents: number;
  totalCents: number;
  openInvoiceCount: number;
  /** Cash received during the month (P5 #24): sum of paidAmountCents (grossRate
   *  where unrecorded) over invoices whose paidDate falls in the month; COD and
   *  Cancelled loads excluded. Computed live server-side, 0 when none. */
  collectedCents: number;
  createdAt: string;
}

export const arSnapshotsKey = ["ar-snapshots"] as const;

/** useArSnapshots — GET /api/ar-snapshots → ArSnapshotRow[] (newest month first).
 *  No initialData: an org with no captured months yet renders nothing
 *  (zero-noise), so there's no empty-flash to guard — same reasoning as
 *  useQboExpenses. */
export function useArSnapshots() {
  return useQuery<ArSnapshotRow[]>({
    queryKey: arSnapshotsKey,
    queryFn: () => requestJson<ArSnapshotRow[]>("/api/ar-snapshots"),
  });
}
