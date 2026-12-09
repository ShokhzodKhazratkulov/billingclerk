"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ClipboardText, DownloadSimple } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { DriverDot } from "@/components/driver-dot";
import { EmptyState } from "@/components/empty-state";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import {
  inspectionPhotoLabel,
  inspectionsCsv,
  inspectionStatusLabel,
  inspectionStatusVariant,
} from "@/lib/compliance-ui";
import { formatDateUTC } from "@/lib/date-utils";
import {
  fetchAllInspectionRows,
  useInspectionIndex,
  type InspectionIndexFilters,
} from "@/lib/hooks/use-inspections";
import type { InspectionIndexRow } from "@/lib/inspection-index-shared";
import { downloadCsv } from "@/lib/table-export";

const columns: ColumnDef<InspectionIndexRow, unknown>[] = [
  {
    accessorKey: "load.loadNumber",
    id: "loadNumber",
    header: "Load",
    meta: { mobilePriority: 1, export: (row) => row.load.loadNumber ?? "" },
    cell: ({ row }) => (
      <Link
        href={`/inspections/${encodeURIComponent(row.original.id)}`}
        className="font-medium text-foreground hover:text-primary hover:underline"
      >
        {row.original.load.loadNumber ?? "Open inspection"}
      </Link>
    ),
  },
  {
    id: "route",
    header: "Route",
    accessorFn: (row) => `${row.load.origin} → ${row.load.destination}`,
    meta: {
      mobilePriority: 2,
      export: (row) => `${row.load.origin} → ${row.load.destination}`,
    },
    cell: ({ row }) => (
      <span className="block max-w-[280px] truncate text-sm">
        {row.original.load.origin} → {row.original.load.destination}
      </span>
    ),
  },
  {
    accessorKey: "driver.name",
    id: "driver",
    header: "Driver",
    meta: { export: (row) => row.driver?.name ?? "Unassigned" },
    cell: ({ row }) =>
      row.original.driver ? (
        <span className="flex items-center gap-2">
          <DriverDot driverId={row.original.driver.id} />
          {row.original.driver.name}
        </span>
      ) : (
        <span className="text-muted-foreground">Unassigned</span>
      ),
  },
  {
    accessorKey: "status",
    header: "Status",
    meta: { mobilePriority: 3, export: (row) => inspectionStatusLabel(row.status) },
    cell: ({ row }) => (
      <Badge variant={inspectionStatusVariant(row.original.status)}>
        {inspectionStatusLabel(row.original.status)}
      </Badge>
    ),
  },
  {
    accessorKey: "damageCount",
    header: "Damage",
    meta: { export: (row) => row.damageCount },
    cell: ({ row }) => <span className="tabular-nums">{row.original.damageCount}</span>,
  },
  {
    id: "photos",
    header: "Photos",
    accessorFn: (row) => row.photoCounts.total,
    meta: { export: inspectionPhotoLabel },
    cell: ({ row }) => (
      <span className="text-xs text-muted-foreground" title={inspectionPhotoLabel(row.original)}>
        {row.original.photoCounts.total} ({row.original.photoCounts.Pickup}/{row.original.photoCounts.Delivery})
      </span>
    ),
  },
  {
    accessorKey: "createdAt",
    header: "Created",
    meta: { mobileHidden: true, export: (row) => formatDateUTC(row.createdAt) },
    cell: ({ row }) => formatDateUTC(row.original.createdAt),
  },
];

export function InspectionsTable({ filters }: { filters: InspectionIndexFilters }) {
  const query = useInspectionIndex(filters);
  const [isExporting, setIsExporting] = useState(false);
  const rows = useMemo(
    () => query.data?.pages.flatMap((page) => page.rows) ?? [],
    [query.data]
  );

  const exportRows = async () => {
    setIsExporting(true);
    try {
      const allRows = await fetchAllInspectionRows(filters);
      downloadCsv(inspectionsCsv(allRows), "compliance-inspections");
      toast.success(`Exported ${allRows.length} ${allRows.length === 1 ? "inspection" : "inspections"}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to export inspections");
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <section aria-labelledby="inspections-heading" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="inspections-heading" className="text-lg font-semibold text-foreground">Inspections</h2>
          <p className="text-sm text-muted-foreground">Fleet pickup and delivery inspection history.</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void exportRows()}
          isLoading={isExporting}
          disabled={query.isLoading || Boolean(query.error)}
        >
          <DownloadSimple weight="bold" /> Export CSV
        </Button>
      </div>

      {query.isLoading ? (
        <Card className="p-0 overflow-hidden"><TableSkeleton rows={8} cols={7} /></Card>
      ) : query.error ? (
        <QueryError message={query.error.message} onRetry={() => void query.refetch()} />
      ) : (
        <>
          <Card className="p-0 overflow-hidden">
            <DataTable
              columns={columns}
              data={rows}
              getRowId={(row) => row.id}
              persistKey="compliance-inspections"
              initialSort={[{ id: "createdAt", desc: true }]}
              showExport={false}
              emptyState={
                <EmptyState
                  icon={ClipboardText}
                  title="No inspections found"
                  description="No inspection rows match the current status filter."
                />
              }
            />
          </Card>
          {query.hasNextPage ? (
            <div className="flex justify-center">
              <Button
                variant="outline"
                onClick={() => void query.fetchNextPage()}
                isLoading={query.isFetchingNextPage}
              >
                Load more
              </Button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
