"use client";

/**
 * Broker loads drill-down table — extracted from customers-section.tsx
 * (P-BILLING.filters split, keeps that file under the ~600 LOC soft ceiling as
 * the aging-bucket filter chip grew it past that line). Byte-identical
 * behavior to the pre-split inline BrokerLoadsTable: this broker's loads
 * (newest first) in a compact inner table, each row a jump to /billing so the
 * user can invoice/collect it — the Customers↔Billing bridge. grossRate is
 * integer cents; formatUSD only at the render edge.
 */
import Link from "next/link";
import { StatusDot } from "@/components/kit/status-dot";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { EmptyState } from "@/components/empty-state";
import { Receipt } from "@/components/kit/icons";
import { formatUSD } from "@/lib/money";
import { invoiceStatusVariant } from "@/lib/status-colors";

// Mirrors BrokerLoad in src/lib/customer.ts — the Billing↔Customers bridge.
// grossRate is integer cents.
export type BrokerLoad = {
  id: string;
  loadNumber: string | null;
  status: string;
  origin: string | null;
  destination: string | null;
  grossRate: number; // cents
  invoiceStatus: string | null;
  invoiceNumber: string | null;
  dueDate: string | null; // ISO
  paidDate: string | null; // ISO
};

const columns: ColumnDef<BrokerLoad>[] = [
  {
    accessorKey: "loadNumber",
    header: "Load #",
    meta: { width: 110, mobilePriority: 1 },
    cell: ({ row }) => (
      <Link href="/billing" className="font-medium text-primary hover:underline">
        {row.original.loadNumber ?? "—"}
      </Link>
    ),
  },
  {
    accessorKey: "status",
    header: "Status",
    meta: { width: 110, cellClassName: "text-muted-foreground", mobilePriority: 3 },
  },
  {
    id: "lane",
    accessorFn: (load) => [load.origin, load.destination].filter(Boolean).join(" → ") || "—",
    header: "Lane",
    meta: { width: 250, cellClassName: "text-muted-foreground", mobilePriority: 2 },
  },
  {
    accessorKey: "grossRate",
    header: "Gross",
    meta: { width: 120, cellClassName: "text-right tabular-nums" },
    cell: ({ row }) => formatUSD(row.original.grossRate),
  },
  {
    accessorKey: "invoiceStatus",
    header: "Invoice",
    meta: { width: 130, mobilePriority: 4 },
    cell: ({ row }) => (
      <StatusDot variant={invoiceStatusVariant(row.original.invoiceStatus)}>
        {row.original.invoiceStatus ?? "Unbilled"}
      </StatusDot>
    ),
  },
  {
    accessorKey: "invoiceNumber",
    header: "Invoice #",
    meta: { width: 120, cellClassName: "tabular-nums text-muted-foreground", mobileHidden: true },
    cell: ({ row }) => row.original.invoiceNumber ?? "—",
  },
];

export const BrokerLoadsTable: React.FC<{ broker: { name: string; loads: BrokerLoad[] } }> = ({ broker }) => {
  if (broker.loads.length === 0) {
    return (
      <EmptyState
        icon={Receipt}
        title="No loads with financials"
        description="No loads with financials recorded for this broker."
        className="py-4"
      />
    );
  }
  return (
    <div className="space-y-2">
      <div className="text-xs font-medium text-muted-foreground px-1">
        {broker.name} · {broker.loads.length} load{broker.loads.length === 1 ? "" : "s"} — click a row to bill or collect
      </div>
      <DataTable
        columns={columns}
        data={broker.loads}
        getRowId={(load) => load.id}
        pageSize={5000}
        showPageSize={false}
        showColumnToggle={false}
        showExport={false}
        emptyState={
          <EmptyState
            icon={Receipt}
            title="No loads with financials"
            description="No loads with financials recorded for this broker."
            className="py-4"
          />
        }
        containerClassName="max-h-none rounded-lg border border-border-strong bg-card"
      />
    </div>
  );
};
