"use client";

/**
 * A unit's DVIR history (FLT-9 Inspections tab): summary rows from
 * GET /api/fleet/[kind]/[id]/inspections. Driver NAME, never an id (C-63).
 */
import { Badge } from "@/components/kit/badge";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { EmptyState } from "@/components/empty-state";
import { ClipboardText } from "@/components/kit/icons";
import { formatDateUTC } from "@/lib/date-utils";
import type { UnitInspectionRow } from "@/lib/hooks/use-fleet-units";

function duration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

const columns: ColumnDef<UnitInspectionRow>[] = [
  {
    accessorKey: "shiftDate",
    header: "Date",
    meta: { mobilePriority: 1, width: 130, export: (row) => row.shiftDate },
    cell: ({ row }) => <span className="tabular-nums">{formatDateUTC(row.original.shiftDate)}</span>,
  },
  {
    accessorKey: "type",
    header: "Type",
    meta: { width: 100, export: (row) => row.type },
    cell: ({ row }) => (row.original.type === "PostTrip" ? "Post-trip" : "Pre-trip"),
  },
  {
    accessorKey: "driverName",
    header: "Driver",
    meta: { mobilePriority: 2, width: 180, export: (row) => row.driverName },
  },
  {
    accessorKey: "odometer",
    header: "Odometer",
    meta: { width: 120, className: "text-right", cellClassName: "text-right", export: (row) => row.odometer },
    cell: ({ row }) => (row.original.odometer === null ? <span className="text-muted-foreground">—</span> : <span className="tabular-nums">{row.original.odometer.toLocaleString()} mi</span>),
  },
  {
    accessorKey: "durationSec",
    header: "Duration",
    meta: { width: 100, mobileHidden: true, export: (row) => row.durationSec },
    cell: ({ row }) => <span className="tabular-nums">{duration(row.original.durationSec)}</span>,
  },
  {
    id: "defects",
    header: "Defects",
    accessorFn: (row) => row.openDefects,
    meta: { mobilePriority: 3, width: 130, export: (row) => (row.hasDefects ? `${row.openDefects} open` : "none") },
    cell: ({ row }) =>
      !row.original.hasDefects ? <Badge variant="success">None</Badge>
        : row.original.openDefects > 0 ? <Badge variant="warning">{row.original.openDefects} open</Badge>
        : <Badge variant="neutral">Repaired</Badge>,
  },
  {
    accessorKey: "safeToOperate",
    header: "Safe to operate",
    meta: { width: 140, export: (row) => (row.safeToOperate ? "Yes" : "No") },
    cell: ({ row }) => (row.original.safeToOperate ? <Badge variant="success">Yes</Badge> : <Badge variant="error">No</Badge>),
  },
  {
    accessorKey: "status",
    header: "Status",
    meta: { width: 110, export: (row) => row.status },
    cell: ({ row }) => (row.original.status === "Voided" ? <Badge variant="neutral">Voided</Badge> : <Badge variant="info">Completed</Badge>),
  },
];

export function UnitInspectionsTable({ rows, persistKey }: { rows: UnitInspectionRow[]; persistKey: string }) {
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(row) => row.id}
      persistKey={persistKey}
      initialSort={[{ id: "shiftDate", desc: true }]}
      emptyState={
        <EmptyState
          icon={ClipboardText}
          title="No inspections in this window"
          description="Pre-trip and post-trip inspections drivers submit from the app for this unit appear here."
        />
      }
    />
  );
}
