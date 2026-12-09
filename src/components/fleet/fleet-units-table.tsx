"use client";

/**
 * The /fleet list (FLT-9). Every cell is a HUMAN identifier or a stored
 * value — unit number, year/make/model, driver names, the documents and
 * defects badges — never a cuid (C-63). DataTable (bare <table> is
 * lint-banned, NO_BARE_TABLE). The documents column renders the server's
 * per-unit fold of the expiring reader; it is never recomputed here.
 */
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { EmptyState } from "@/components/empty-state";
import { Truck as TruckIcon } from "@/components/kit/icons";
import type { FleetTrailerRow, FleetTruckRow, FleetUnitRow } from "@/lib/hooks/use-fleet-units";
import { assignedDriversLabel, defectsBadge, docsAttentionBadge, maintenanceBadge, unitDescription, unitStatusBadge } from "@/lib/fleet/view";
import type { FleetUnitKind } from "@/lib/fleet/validation";

function statusCell(row: FleetUnitRow) {
  const b = unitStatusBadge(row.status);
  return (
    <span className="flex items-center gap-1.5">
      <Badge variant={b.variant}>{b.label}</Badge>
      {row.archivedAt ? <Badge variant="neutral">Retired</Badge> : null}
    </span>
  );
}

const shared: ColumnDef<FleetUnitRow>[] = [
  {
    accessorKey: "unitNumber",
    header: "Unit #",
    meta: { mobilePriority: 1, width: 120, export: (row) => row.unitNumber },
    cell: ({ row }) => <span className="font-medium text-foreground">{row.original.unitNumber}</span>,
  },
  {
    id: "description",
    header: "Description",
    accessorFn: (row) => unitDescription(row),
    meta: { mobilePriority: 2, width: 200, export: (row) => unitDescription(row) },
    cell: ({ row }) => unitDescription(row.original),
  },
];

const tail: ColumnDef<FleetUnitRow>[] = [
  {
    id: "drivers",
    header: "Drivers",
    accessorFn: (row) => assignedDriversLabel(row.drivers),
    meta: { mobilePriority: 3, width: 180, export: (row) => assignedDriversLabel(row.drivers) },
    cell: ({ row }) => (
      <span className={row.original.drivers.length ? "" : "text-muted-foreground"}>{assignedDriversLabel(row.original.drivers)}</span>
    ),
  },
  {
    id: "docs",
    header: "Documents",
    accessorFn: (row) => row.docs.expired * 1000 + row.docs.due,
    meta: { width: 130, export: (row) => docsAttentionBadge(row.docs).label },
    cell: ({ row }) => { const b = docsAttentionBadge(row.original.docs); return <Badge variant={b.variant}>{b.label}</Badge>; },
  },
  {
    id: "maintenance",
    header: "Maintenance",
    accessorFn: (row) => row.maintenance.overdue * 1000 + row.maintenance.dueSoon,
    meta: { width: 130, export: (row) => maintenanceBadge(row.maintenance).label },
    cell: ({ row }) => { const b = maintenanceBadge(row.original.maintenance); return b.label === "—" ? <span className="text-muted-foreground">—</span> : <Badge variant={b.variant}>{b.label}</Badge>; },
  },
  {
    accessorKey: "openDefects",
    header: "Defects",
    sortDescFirst: true,
    meta: { width: 110, export: (row) => row.openDefects },
    cell: ({ row }) => { const b = defectsBadge(row.original.openDefects); return <Badge variant={b.variant}>{b.label}</Badge>; },
  },
  {
    accessorKey: "status",
    header: "Status",
    meta: { mobilePriority: 4, width: 170, export: (row) => unitStatusBadge(row.status).label + (row.archivedAt ? " (retired)" : "") },
    cell: ({ row }) => statusCell(row.original),
  },
];

const truckColumns: ColumnDef<FleetUnitRow>[] = [
  ...shared,
  {
    id: "plate",
    header: "Plate",
    accessorFn: (row) => (row.kind === "truck" ? [row.licensePlate, row.plateState].filter(Boolean).join(" ") : ""),
    meta: { width: 120, mobileHidden: true, export: (row) => [row.licensePlate, row.plateState].filter(Boolean).join(" ") },
    cell: ({ row }) => [row.original.licensePlate, row.original.plateState].filter(Boolean).join(" ") || <span className="text-muted-foreground">—</span>,
  },
  {
    id: "odometer",
    header: "Odometer",
    accessorFn: (row) => (row.kind === "truck" ? row.odometer ?? -1 : -1),
    meta: { width: 120, className: "text-right", cellClassName: "text-right", export: (row) => (row.kind === "truck" ? row.odometer : null) },
    cell: ({ row }) => {
      const r = row.original as FleetTruckRow;
      return r.odometer === null ? <span className="text-muted-foreground">—</span> : <span className="tabular-nums">{r.odometer.toLocaleString()} mi</span>;
    },
  },
  ...tail,
];

function trailerTypeLabel(row: FleetTrailerRow): string {
  const bits = [row.trailerType, `${row.nominalVehicleCapacity}-car`];
  if (row.enclosed) bits.push("enclosed");
  if (row.inoperableCapable) bits.push("inop");
  return bits.join(" · ");
}

const trailerColumns: ColumnDef<FleetUnitRow>[] = [
  ...shared,
  {
    id: "type",
    header: "Type",
    accessorFn: (row) => (row.kind === "trailer" ? trailerTypeLabel(row) : ""),
    meta: { width: 200, export: (row) => (row.kind === "trailer" ? trailerTypeLabel(row) : "") },
    cell: ({ row }) => (row.original.kind === "trailer" ? trailerTypeLabel(row.original) : "—"),
  },
  ...tail,
];

export function FleetUnitsTable({ kind, rows, onOpen }: { kind: FleetUnitKind; rows: FleetUnitRow[]; onOpen: (row: FleetUnitRow) => void }) {
  const columns = (kind === "truck" ? truckColumns : trailerColumns).map((column): ColumnDef<FleetUnitRow> =>
    column.accessorKey === "unitNumber" ? {
      ...column,
      cell: ({ row }) => (
        <Button variant="ghost" size="sm" className="h-auto min-h-8 px-0 text-left font-medium whitespace-normal break-all"
          aria-label={`Open ${kind} ${row.original.unitNumber}`} onClick={() => onOpen(row.original)}>
          {row.original.unitNumber}
        </Button>
      ),
    } : column
  );
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(row) => row.id}
      persistKey={`fleet-${kind}s`}
      initialSort={[{ id: "unitNumber", desc: false }]}
      onRowClick={(row) => onOpen(row)}
      rowClassName="cursor-pointer"
      emptyState={
        <EmptyState
          icon={TruckIcon}
          title={kind === "truck" ? "No trucks yet" : "No trailers yet"}
          description={kind === "truck"
            ? "Add the first truck — its documents, DVIRs and maintenance will live on its page."
            : "Add the first trailer with its deck capacity — the capacity check reads it, so there is nothing to derive it from."}
        />
      }
    />
  );
}
