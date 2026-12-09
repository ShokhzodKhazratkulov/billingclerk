"use client";

/**
 * The register list (SAF-5). Every cell is a HUMAN identifier or a stored
 * value: driver name, unit number, formatUSD(totalFineCents), the OOS badge
 * and the status badge — all through src/lib/roadside/view.ts, never a cuid
 * (C-63). The rollup columns render AS STORED (server-derived, C-2).
 * DataTable (bare <table> is lint-banned, NO_BARE_TABLE).
 */
import { Badge } from "@/components/kit/badge";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { EmptyState } from "@/components/empty-state";
import { ClipboardText } from "@/components/kit/icons";
import { driverLabel, fineLabel, inspectionDateLabel, levelLabel, locationLabel, statusBadge, unitLabel } from "@/lib/roadside/view";
import type { RoadsideInspectionRow } from "@/lib/hooks/use-roadside";

const columns: ColumnDef<RoadsideInspectionRow>[] = [
  {
    accessorKey: "reportNumber",
    header: "Report #",
    meta: { mobilePriority: 1, width: 160, export: (row) => row.reportNumber },
    cell: ({ row }) => <span className="font-medium text-foreground">{row.original.reportNumber}</span>,
  },
  {
    accessorKey: "inspectionDate",
    header: "Date",
    meta: { mobilePriority: 2, width: 150, export: (row) => inspectionDateLabel(row) },
    cell: ({ row }) => <span className="tabular-nums">{inspectionDateLabel(row.original)}</span>,
  },
  {
    accessorKey: "level",
    header: "Level",
    meta: { width: 90, export: (row) => levelLabel(row.level) },
    cell: ({ row }) => <span title={levelLabel(row.original.level)}>Level {row.original.level}</span>,
  },
  {
    id: "driver",
    header: "Driver",
    accessorFn: (row) => driverLabel(row),
    meta: { mobilePriority: 3, width: 180, export: (row) => driverLabel(row) },
    cell: ({ row }) => driverLabel(row.original),
  },
  {
    id: "unit",
    header: "Unit",
    accessorFn: (row) => unitLabel(row),
    meta: { width: 130, export: (row) => unitLabel(row) },
    cell: ({ row }) => unitLabel(row.original),
  },
  {
    id: "location",
    header: "Location",
    accessorFn: (row) => locationLabel(row),
    meta: { width: 160, mobileHidden: true, export: (row) => locationLabel(row) },
    cell: ({ row }) => locationLabel(row.original),
  },
  {
    accessorKey: "outOfService",
    header: "OOS",
    meta: { width: 80, export: (row) => (row.outOfService ? "Yes" : "No") },
    cell: ({ row }) => (row.original.outOfService ? <Badge variant="error">OOS</Badge> : <span className="text-muted-foreground">—</span>),
  },
  {
    accessorKey: "totalFineCents",
    header: "Fines",
    sortDescFirst: true,
    meta: { width: 110, className: "text-right", cellClassName: "text-right", export: (row) => fineLabel(row) },
    cell: ({ row }) => <span className="tabular-nums">{fineLabel(row.original)}</span>,
  },
  {
    id: "violations",
    header: "Violations",
    accessorFn: (row) => row._count.violations,
    meta: { width: 100, export: (row) => row._count.violations },
    cell: ({ row }) => <span className="tabular-nums">{row.original._count.violations}</span>,
  },
  {
    accessorKey: "status",
    header: "Status",
    meta: { mobilePriority: 4, width: 170, export: (row) => statusBadge(row.status).label },
    cell: ({ row }) => {
      const b = statusBadge(row.original.status);
      return (
        <span className="flex items-center gap-1.5">
          <Badge variant={b.variant}>{b.label}</Badge>
          {row.original.archivedAt ? <Badge variant="neutral">Archived</Badge> : null}
        </span>
      );
    },
  },
];

export function RoadsideTable({ rows, onOpen }: { rows: RoadsideInspectionRow[]; onOpen: (id: string) => void }) {
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(row) => row.id}
      persistKey="safety-roadside"
      initialSort={[{ id: "inspectionDate", desc: true }]}
      onRowClick={(row) => onOpen(row.id)}
      rowClassName="cursor-pointer"
      emptyState={
        <EmptyState
          icon={ClipboardText}
          title="No roadside inspections"
          description="Record the first one with New inspection — the report, its violations and the correction certification live here."
        />
      }
    />
  );
}
