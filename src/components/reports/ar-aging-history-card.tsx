"use client";

import { useMemo } from "react";
import Link from "next/link";
import { ArrowRight } from "@/components/kit/icons";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { formatUSD } from "@/lib/money";
import { formatDateUTC } from "@/lib/date-utils";
import { useArSnapshots, type ArSnapshotRow } from "@/lib/hooks/use-ar-snapshots";

/** Month label for a snapshot's monthKey (the closed month), e.g. "Jun 2026". */
function monthLabel(iso: string): string {
  return formatDateUTC(iso, { month: "short", year: "numeric" });
}

/**
 * AR aging history card (Phase C, Reports page). Read-only table of the
 * point-in-time AR aging snapshots the daily billing cron captures once per closed
 * month — the historical companion to the dashboard's live AR aging bar (which
 * only ever shows "as of today"). Month → Current / 31-60 / 61-90 / 90+ / Total /
 * Open invoices.
 *
 * ZERO-NOISE RENDER RULE (same as QboExpensesCard): render NOTHING when there are
 * no snapshots yet — a fresh org (the cron hasn't hit a month-close capture window
 * yet) should never see an empty "AR aging history" shell on an already-dense
 * page. Minimal v1 (Sonnet polishes later): the shared DataTable (bare <table> is
 * banned by lint — sticky headers/a11y/virtualization live in one place), no charts.
 */
export function ArAgingHistoryCard() {
  const { data, isLoading, error, refetch } = useArSnapshots();

  const columns = useMemo<ColumnDef<ArSnapshotRow>[]>(
    () => [
      {
        id: "month",
        accessorFn: (r) => r.monthKey,
        header: "Month",
        cell: ({ row }) => <span className="whitespace-nowrap">{monthLabel(row.original.monthKey)}</span>,
      },
      moneyCol("current", "Current", (r) => r.currentCents),
      moneyCol("d31_60", "31-60", (r) => r.d31_60Cents),
      moneyCol("d61_90", "61-90", (r) => r.d61_90Cents),
      moneyCol("d90plus", "90+", (r) => r.d90plusCents, "text-destructive"),
      moneyCol("total", "Total", (r) => r.totalCents, "font-medium"),
      // Collected (#24): cash received during the month — the motion companion
      // to the point-in-time outstanding buckets on its left.
      moneyCol("collected", "Collected", (r) => r.collectedCents, "text-success font-medium"),
      {
        id: "openInvoiceCount",
        accessorFn: (r) => r.openInvoiceCount,
        header: "Open invoices",
        meta: { className: "text-right", cellClassName: "text-right tabular-nums text-muted-foreground" },
        cell: ({ getValue }) => String(getValue()),
      },
    ],
    []
  );

  if (isLoading) {
    return <BlockSkeleton className="h-48" />;
  }
  if (error) {
    return <QueryError message={error.message} onRetry={() => refetch()} />;
  }
  // Zero-noise: nothing captured yet → no card at all.
  if (!data || data.length === 0) return null;

  return (
    <div className="space-y-3 p-6 bg-card rounded-xl border text-left">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <h4 className="text-sm font-bold text-foreground">AR aging history</h4>
          <p className="text-xs text-muted-foreground mt-1">
            Your accounts-receivable aging captured at each month&apos;s close.
            Collected = cash received that month (invoice total where the exact
            amount wasn&apos;t recorded).
          </p>
        </div>
        {/* Cross-link (#30): live as-of-today buckets + the overdue call list
            live on the Dashboard's AR command center — point there instead of
            duplicating an aging dimension in the builder. */}
        <Link
          href="/"
          className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline underline-offset-2 shrink-0"
        >
          Live aging on the Dashboard
          <ArrowRight className="w-3.5 h-3.5" aria-hidden />
        </Link>
      </div>
      <DataTable<ArSnapshotRow>
        columns={columns}
        data={data}
        getRowId={(row) => row.id}
        pageSize={12}
      />
    </div>
  );
}

/** A right-aligned money column (cents → formatUSD at the edge). */
function moneyCol(
  id: string,
  header: string,
  get: (r: ArSnapshotRow) => number,
  cellClass = ""
): ColumnDef<ArSnapshotRow> {
  return {
    id,
    accessorFn: get,
    header,
    sortDescFirst: true,
    meta: { className: "text-right", cellClassName: `text-right tabular-nums ${cellClass}`.trim() },
    cell: ({ getValue }) => formatUSD(getValue() as number),
  };
}
