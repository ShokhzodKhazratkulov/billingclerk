"use client";

/**
 * The fuel ledger list. Gallons in thousandths and cents render through
 * fuel/derive.ts + money.ts (price per gallon is derived here as a MIRROR of
 * the server's; the stored cents are what totals use). Human identifiers only.
 */
import { Badge } from "@/components/kit/badge";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { EmptyState } from "@/components/empty-state";
import { CurrencyDollar } from "@/components/kit/icons";
import { formatDateUTC } from "@/lib/date-utils";
import { formatUSD } from "@/lib/money";
import { formatGallons, pricePerGallonCents } from "@/lib/fuel/derive";
import type { FuelRow } from "@/lib/hooks/use-fuel";

const columns: ColumnDef<FuelRow>[] = [
  { accessorKey: "purchasedOn", header: "Date", meta: { mobilePriority: 1, width: 120, export: (r) => r.purchasedOn.slice(0, 10) }, cell: ({ row }) => <span className="tabular-nums">{formatDateUTC(row.original.purchasedOn)}</span> },
  { id: "unit", header: "Truck", accessorFn: (r) => r.truck.unitNumber, meta: { mobilePriority: 2, width: 100, export: (r) => r.truck.unitNumber }, cell: ({ row }) => <span className="font-medium">{row.original.truck.unitNumber}</span> },
  { id: "driver", header: "Driver", accessorFn: (r) => r.driver?.name ?? "", meta: { width: 160, mobileHidden: true, export: (r) => r.driver?.name ?? "" }, cell: ({ row }) => row.original.driver?.name ?? <span className="text-muted-foreground">—</span> },
  { accessorKey: "jurisdiction", header: "State", meta: { width: 70, export: (r) => r.jurisdiction } },
  { id: "vendor", header: "Vendor", accessorFn: (r) => [r.vendorName, r.location].filter(Boolean).join(" · "), meta: { width: 200, mobileHidden: true, export: (r) => [r.vendorName, r.location].filter(Boolean).join(" · ") }, cell: ({ row }) => [row.original.vendorName, row.original.location].filter(Boolean).join(" · ") || <span className="text-muted-foreground">—</span> },
  { accessorKey: "productType", header: "Product", meta: { width: 90, export: (r) => r.productType }, cell: ({ row }) => <Badge variant={row.original.productType === "DEF" ? "info" : "neutral"}>{row.original.productType}</Badge> },
  { accessorKey: "gallonsThousandths", header: "Gallons", meta: { mobilePriority: 3, width: 100, className: "text-right", cellClassName: "text-right", export: (r) => formatGallons(r.gallonsThousandths) }, cell: ({ row }) => <span className="tabular-nums">{formatGallons(row.original.gallonsThousandths)}</span> },
  { id: "ppg", header: "$/gal", accessorFn: (r) => pricePerGallonCents(r.totalCents, r.gallonsThousandths), meta: { width: 90, className: "text-right", cellClassName: "text-right", export: (r) => formatUSD(pricePerGallonCents(r.totalCents, r.gallonsThousandths)) }, cell: ({ row }) => <span className="tabular-nums">{formatUSD(pricePerGallonCents(row.original.totalCents, row.original.gallonsThousandths))}</span> },
  { accessorKey: "totalCents", header: "Total", sortDescFirst: true, meta: { mobilePriority: 4, width: 110, className: "text-right", cellClassName: "text-right", export: (r) => formatUSD(r.totalCents) }, cell: ({ row }) => <span className="tabular-nums font-medium">{formatUSD(row.original.totalCents)}</span> },
  { accessorKey: "odometer", header: "Odometer", meta: { width: 110, mobileHidden: true, className: "text-right", cellClassName: "text-right", export: (r) => r.odometer }, cell: ({ row }) => row.original.odometer === null ? <span className="text-muted-foreground">—</span> : <span className="tabular-nums">{row.original.odometer.toLocaleString()}</span> },
  { id: "flags", header: "", accessorFn: (r) => (r.voidedAt ? 2 : r.chargeback ? 1 : 0), meta: { width: 140, export: (r) => (r.voidedAt ? "voided" : r.chargeback ? "chargeback" : r.source) },
    cell: ({ row }) => (
      <span className="flex flex-wrap gap-1">
        {row.original.voidedAt ? <Badge variant="neutral">Voided</Badge> : null}
        {row.original.chargeback ? <Badge variant={row.original.chargebackLineId ? "success" : "warning"}>{row.original.chargebackLineId ? "Charged back" : "Chargeback"}</Badge> : null}
        {row.original.source === "import" ? <Badge variant="outline">Import</Badge> : null}
      </span>
    ) },
];

export function FuelTable({ rows, onOpen, persistKey = "fleet-fuel" }: { rows: FuelRow[]; onOpen: (row: FuelRow) => void; persistKey?: string }) {
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      persistKey={persistKey}
      initialSort={[{ id: "purchasedOn", desc: true }]}
      onRowClick={(row) => onOpen(row)}
      rowClassName="cursor-pointer"
      emptyState={<EmptyState icon={CurrencyDollar} title="No fuel purchases" description="Add a receipt by hand or import your fuel-card statement — the ledger feeds MPG, cost per mile, driver chargebacks and the IFTA worksheet." />}
    />
  );
}
