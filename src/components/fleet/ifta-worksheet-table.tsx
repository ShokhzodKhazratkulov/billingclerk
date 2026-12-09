"use client";

/**
 * The two IFTA tables (Wave D): the quarter's worksheet by jurisdiction and
 * the entered-miles rows behind it. Every figure comes from the server fold
 * (src/lib/ifta/derive.ts) — nothing is recomputed here, so the tiles, the
 * rows and the CSV cannot disagree. Gallons are integer thousandths formatted
 * at the edge; a net credit prints with a leading minus.
 */
import { Badge } from "@/components/kit/badge";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { EmptyState } from "@/components/empty-state";
import { MapPin, Route } from "@/components/kit/icons";
import { formatGallons } from "@/lib/fuel/derive";
import { formatSignedGallons, type WorksheetRow } from "@/lib/ifta/derive";
import type { IftaEntryRow } from "@/lib/hooks/use-ifta";

const right = { className: "text-right", cellClassName: "text-right" } as const;
const gallonsCsv = (v: number | null) => (v === null ? "" : (v / 1000).toFixed(3));

const worksheetColumns: ColumnDef<WorksheetRow>[] = [
  {
    accessorKey: "jurisdiction",
    header: "Jurisdiction",
    meta: { mobilePriority: 1, width: 140, export: (row) => row.jurisdiction },
    cell: ({ row }) => (
      <span className="flex items-center gap-1.5">
        <span className="font-medium text-foreground">{row.original.jurisdiction}</span>
        {row.original.member ? null : <Badge variant="neutral">Non-member</Badge>}
      </span>
    ),
  },
  { id: "miles", header: "Miles", accessorFn: (row) => row.totalMiles, meta: { ...right, width: 120, mobilePriority: 2, export: (row) => String(row.totalMiles) }, cell: ({ row }) => <span className="tabular-nums">{row.original.totalMiles.toLocaleString()}</span> },
  { id: "purchased", header: "Purchased gal", accessorFn: (row) => row.purchasedGallonsThousandths, meta: { ...right, width: 130, export: (row) => gallonsCsv(row.purchasedGallonsThousandths) }, cell: ({ row }) => <span className="tabular-nums">{formatGallons(row.original.purchasedGallonsThousandths)}</span> },
  { id: "taxable", header: "Taxable gal", accessorFn: (row) => row.taxableGallonsThousandths ?? -1, meta: { ...right, width: 130, export: (row) => (row.member ? gallonsCsv(row.taxableGallonsThousandths) : "") }, cell: ({ row }) => <span className="tabular-nums">{row.original.member ? formatSignedGallons(row.original.taxableGallonsThousandths) : "—"}</span> },
  {
    id: "net", header: "Net gal (+ owed / − credit)", accessorFn: (row) => row.netGallonsThousandths ?? 0,
    meta: { ...right, width: 190, mobilePriority: 3, export: (row) => (row.member ? gallonsCsv(row.netGallonsThousandths) : "") },
    cell: ({ row }) => {
      const v = row.original.member ? row.original.netGallonsThousandths : null;
      return <span className={`tabular-nums ${v !== null && v > 0 ? "text-destructive" : v !== null && v < 0 ? "text-success" : ""}`}>{row.original.member ? formatSignedGallons(v) : "—"}</span>;
    },
  },
];

export function IftaWorksheetTable({ rows, quarter }: { rows: WorksheetRow[]; quarter: string }) {
  return (
    <DataTable
      columns={worksheetColumns}
      data={rows}
      getRowId={(r) => r.jurisdiction}
      persistKey={`ifta-worksheet-${quarter}`}
      showExport
      initialSort={[{ id: "jurisdiction", desc: false }]}
      emptyState={<EmptyState icon={MapPin} title="Nothing in this quarter" description="Enter jurisdiction miles for each truck; fuel purchases flow in from the ledger." />}
    />
  );
}

const entryColumns: ColumnDef<IftaEntryRow>[] = [
  { id: "unit", header: "Unit #", accessorFn: (row) => row.truck.unitNumber, meta: { mobilePriority: 1, width: 130, export: (row) => row.truck.unitNumber }, cell: ({ row }) => <span className="font-medium text-foreground">{row.original.truck.unitNumber}</span> },
  { accessorKey: "jurisdiction", header: "Jurisdiction", meta: { mobilePriority: 2, width: 120, export: (row) => row.jurisdiction } },
  { id: "miles", header: "Miles", accessorFn: (row) => row.totalMiles, meta: { ...right, width: 120, mobilePriority: 3, export: (row) => String(row.totalMiles) }, cell: ({ row }) => <span className="tabular-nums">{row.original.totalMiles.toLocaleString()}</span> },
  { id: "source", header: "Source", accessorFn: (row) => row.source ?? "", meta: { export: (row) => row.source ?? "" }, cell: ({ row }) => <span className="text-muted-foreground">{row.original.source ?? "—"}</span> },
];

export function IftaEntriesTable({ rows, onOpen, quarter }: { rows: IftaEntryRow[]; onOpen: (row: IftaEntryRow) => void; quarter: string }) {
  return (
    <DataTable
      columns={entryColumns}
      data={rows}
      getRowId={(r) => r.id}
      onRowClick={onOpen}
      persistKey={`ifta-entries-${quarter}`}
      showExport
      initialSort={[{ id: "unit", desc: false }]}
      emptyState={<EmptyState icon={Route} title="No miles entered" description="Enter each truck's miles per jurisdiction from its trip sheets or ELD quarterly summary." />}
    />
  );
}
