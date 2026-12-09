"use client";

/**
 * The per-unit economics list (FLT-5). Every money cell is integer cents
 * through formatUSD; ratios come from the server's fold — nothing is
 * recomputed here, so the table and the KPI tiles cannot disagree.
 */
import { Badge } from "@/components/kit/badge";
import { DataTable, MoneyText, type ColumnDef } from "@/components/kit/data-table";
import { EmptyState } from "@/components/empty-state";
import { ChartBar } from "@/components/kit/icons";
import { formatPerMile } from "@/lib/fleet/economics-derive";
import { formatMpg } from "@/lib/fuel/derive";
import { toCSVDecimal } from "@/lib/money";
import type { UnitEconomicsRow } from "@/lib/hooks/use-fleet-economics";

const right = { className: "text-right", cellClassName: "text-right" } as const;
const money = (id: keyof UnitEconomicsRow & string, header: string, priority?: number): ColumnDef<UnitEconomicsRow> => ({
  id,
  header,
  accessorFn: (row) => row[id] as number,
  meta: { ...right, width: 120, ...(priority ? { mobilePriority: priority } : {}), export: (row) => toCSVDecimal(row[id] as number) },
  cell: ({ row }) => <MoneyText cents={row.original[id] as number} className={id === "marginCents" && (row.original[id] as number) < 0 ? "text-destructive" : undefined} />,
});

export function milesLabel(row: { miles: number; loads: number; loadsWithMiles: number }): string {
  if (row.loads === 0) return "—";
  return `${row.miles.toLocaleString()} mi (${row.loadsWithMiles} of ${row.loads} loads)`;
}

const columns: ColumnDef<UnitEconomicsRow>[] = [
  {
    accessorKey: "unitNumber",
    header: "Unit #",
    meta: { mobilePriority: 1, width: 130, export: (row) => row.unitNumber },
    cell: ({ row }) => (
      <span className="flex items-center gap-1.5">
        <span className="font-medium text-foreground">{row.original.unitNumber}</span>
        <Badge variant="neutral">{row.original.kind === "truck" ? "Truck" : "Trailer"}</Badge>
        {row.original.archivedAt ? <Badge variant="neutral">Retired</Badge> : null}
      </span>
    ),
  },
  { id: "loads", header: "Loads", accessorFn: (row) => row.loads, meta: { ...right, width: 80, export: (row) => String(row.loads) }, cell: ({ row }) => <span className="tabular-nums">{row.original.loads || "—"}</span> },
  { id: "miles", header: "Miles", accessorFn: (row) => row.miles, meta: { ...right, width: 170, export: (row) => String(row.miles) }, cell: ({ row }) => <span className="tabular-nums">{milesLabel(row.original)}</span> },
  money("revenueCents", "Revenue", 2),
  money("driverPayCents", "Driver pay"),
  money("fuelCents", "Fuel"),
  money("maintenanceCents", "Maintenance"),
  money("marginCents", "Margin", 3),
  { id: "rpm", header: "RPM", accessorFn: (row) => row.rpmCents ?? -1, meta: { ...right, width: 100, export: (row) => (row.rpmCents === null ? "" : toCSVDecimal(row.rpmCents)) }, cell: ({ row }) => <span className="tabular-nums">{formatPerMile(row.original.rpmCents)}</span> },
  { id: "cpm", header: "CPM", accessorFn: (row) => row.cpmCents ?? -1, meta: { ...right, width: 100, export: (row) => (row.cpmCents === null ? "" : toCSVDecimal(row.cpmCents)) }, cell: ({ row }) => <span className="tabular-nums">{formatPerMile(row.original.cpmCents)}</span> },
  { id: "mpg", header: "MPG", accessorFn: (row) => row.mpgHundredths ?? -1, meta: { ...right, width: 80, export: (row) => (row.mpgHundredths === null ? "" : (row.mpgHundredths / 100).toFixed(2)) }, cell: ({ row }) => <span className="tabular-nums">{formatMpg(row.original.mpgHundredths)}</span> },
];

export function EconomicsTable({ rows, onOpen, persistKey }: { rows: UnitEconomicsRow[]; onOpen: (row: UnitEconomicsRow) => void; persistKey: string }) {
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => `${r.kind}:${r.id}`}
      onRowClick={onOpen}
      persistKey={persistKey}
      initialSort={[{ id: "revenueCents", desc: true }]}
      emptyState={<EmptyState icon={ChartBar} title="No units" description="Add a truck or trailer to see its economics." />}
    />
  );
}
