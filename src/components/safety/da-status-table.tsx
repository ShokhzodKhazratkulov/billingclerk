"use client";

/**
 * Per-driver D&A status (SAF-7). Every cell is the server's verdict —
 * a DISPLAY, and the column header says so (C-52). Names, never cuids.
 */
import { Badge } from "@/components/kit/badge";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { EmptyState } from "@/components/empty-state";
import { Users } from "@/components/kit/icons";
import { formatDateUTC } from "@/lib/date-utils";
import { DA_VERDICT_LABELS, type DaVerdict } from "@/lib/drug-alcohol/status";
import type { DaDriverStatusRow } from "@/lib/hooks/use-drug-alcohol";

const VERDICT_VARIANT: Record<DaVerdict, "success" | "warning" | "error"> = { cleared: "success", attention: "warning", "not-cleared": "error" };
const CH_LABEL: Record<string, string> = { current: "Current", expiringSoon: "Due soon", expired: "Lapsed", missingDocument: "Missing", missingConsent: "No consent" };
const day = (v: string | null) => (v ? formatDateUTC(v) : "—");

const columns: ColumnDef<DaDriverStatusRow>[] = [
  { accessorKey: "driverName", header: "Driver", meta: { mobilePriority: 1, width: 180, export: (r) => r.driverName }, cell: ({ row }) => <span className="font-medium text-foreground">{row.original.driverName}</span> },
  {
    id: "verdict", header: "Status (display only)", accessorFn: (r) => r.verdict, meta: { mobilePriority: 2, width: 190, export: (r) => DA_VERDICT_LABELS[r.verdict] },
    cell: ({ row }) => <Badge variant={VERDICT_VARIANT[row.original.verdict]}>{DA_VERDICT_LABELS[row.original.verdict]}</Badge>,
  },
  { id: "pool", header: "Random pool", accessorFn: (r) => r.consortiumName ?? "", meta: { width: 160, export: (r) => r.consortiumName ?? "" }, cell: ({ row }) => (row.original.enrolled ? row.original.consortiumName : <span className="text-muted-foreground">Not enrolled</span>) },
  { id: "pre", header: "Pre-employment", accessorFn: (r) => r.preEmployment, meta: { width: 130, export: (r) => r.preEmployment }, cell: ({ row }) => ({ "on-file": "On file", pending: "Pending", missing: "Missing" })[row.original.preEmployment] },
  { id: "lastRandom", header: "Last random", accessorFn: (r) => r.lastRandomOn ?? "", meta: { width: 120, export: (r) => r.lastRandomOn ?? "" }, cell: ({ row }) => <span className="tabular-nums">{day(row.original.lastRandomOn)}</span> },
  { id: "clearinghouse", header: "Clearinghouse query", accessorFn: (r) => r.clearinghouse ?? "", meta: { width: 150, export: (r) => r.clearinghouse ?? "" }, cell: ({ row }) => (row.original.clearinghouse ? CH_LABEL[row.original.clearinghouse] ?? row.original.clearinghouse : "—") },
  { id: "reasons", header: "Why", accessorFn: (r) => r.reasons.join("; "), meta: { mobilePriority: 3, width: 320, export: (r) => r.reasons.join("; ") }, cell: ({ row }) => <span className="text-xs text-muted-foreground">{row.original.reasons.join(" · ") || "—"}</span> },
];

export function DaStatusTable({ rows, onOpen }: { rows: DaDriverStatusRow[]; onOpen: (driverId: string) => void }) {
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.driverId}
      onRowClick={(r) => onOpen(r.driverId)}
      persistKey="safety-da-status"
      initialSort={[{ id: "driverName", desc: false }]}
      emptyState={<EmptyState icon={Users} title="No active drivers" description="Active drivers appear here with their program status." />}
    />
  );
}
