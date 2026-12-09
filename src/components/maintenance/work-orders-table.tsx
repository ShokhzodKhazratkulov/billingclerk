"use client";

/**
 * The work-order register list (FLT-2′). Human identifiers only — the
 * number, the unit number, the summary — never a cuid (C-63). `totalCents`
 * renders AS STORED (server-derived, C-2). DataTable (NO_BARE_TABLE).
 */
import { Badge } from "@/components/kit/badge";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { EmptyState } from "@/components/empty-state";
import { Wrench } from "@/components/kit/icons";
import type { WorkOrderRow } from "@/lib/hooks/use-work-orders";
import { openedOnLabel, totalLabel, workOrderStatusBadge, workOrderUnitLabel } from "@/lib/maintenance/view";

const columns: ColumnDef<WorkOrderRow>[] = [
  {
    accessorKey: "number",
    header: "Work order",
    meta: { mobilePriority: 1, width: 130, export: (row) => row.number },
    cell: ({ row }) => <span className="font-medium text-foreground">{row.original.number}</span>,
  },
  {
    accessorKey: "openedOn",
    header: "Opened",
    meta: { mobilePriority: 2, width: 130, export: (row) => openedOnLabel(row.openedOn) },
    cell: ({ row }) => <span className="tabular-nums">{openedOnLabel(row.original.openedOn)}</span>,
  },
  {
    id: "unit",
    header: "Unit",
    accessorFn: (row) => workOrderUnitLabel(row),
    meta: { mobilePriority: 3, width: 140, export: (row) => workOrderUnitLabel(row) },
    cell: ({ row }) => workOrderUnitLabel(row.original),
  },
  {
    accessorKey: "summary",
    header: "Summary",
    meta: { width: 260, export: (row) => row.summary },
    cell: ({ row }) => <span className="line-clamp-1">{row.original.summary}</span>,
  },
  {
    id: "lines",
    header: "Lines",
    accessorFn: (row) => row._count.lines,
    meta: { width: 80, mobileHidden: true, export: (row) => row._count.lines },
    cell: ({ row }) => <span className="tabular-nums">{row.original._count.lines}</span>,
  },
  {
    id: "defects",
    header: "Defects",
    accessorFn: (row) => row._count.defects,
    meta: { width: 90, mobileHidden: true, export: (row) => row._count.defects },
    cell: ({ row }) => (row.original._count.defects ? <span className="tabular-nums">{row.original._count.defects}</span> : <span className="text-muted-foreground">—</span>),
  },
  {
    accessorKey: "totalCents",
    header: "Total",
    sortDescFirst: true,
    meta: { mobilePriority: 4, width: 120, className: "text-right", cellClassName: "text-right", export: (row) => totalLabel(row.totalCents) },
    cell: ({ row }) => <span className="tabular-nums">{totalLabel(row.original.totalCents)}</span>,
  },
  {
    accessorKey: "status",
    header: "Status",
    meta: { mobilePriority: 5, width: 130, export: (row) => workOrderStatusBadge(row.status).label },
    cell: ({ row }) => { const b = workOrderStatusBadge(row.original.status); return <Badge variant={b.variant}>{b.label}</Badge>; },
  },
];

export function WorkOrdersTable({ rows, onOpen, persistKey = "fleet-work-orders" }: { rows: WorkOrderRow[]; onOpen: (id: string) => void; persistKey?: string }) {
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(row) => row.id}
      persistKey={persistKey}
      initialSort={[{ id: "openedOn", desc: true }]}
      onRowClick={(row) => onOpen(row.id)}
      rowClassName="cursor-pointer"
      emptyState={
        <EmptyState
          icon={Wrench}
          title="No work orders"
          description="Open the first one with New work order — its lines, the DVIR defects it repairs and its cost all live here and roll up to the unit."
        />
      }
    />
  );
}
