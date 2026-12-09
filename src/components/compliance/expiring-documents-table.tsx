"use client";

import { useMemo } from "react";
import { DownloadSimple, FileText, FileZip } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { DriverDot } from "@/components/driver-dot";
import { EmptyState } from "@/components/empty-state";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/kit/tooltip";
import { rowExpiryState, type ExpiringDocumentRow } from "@/lib/compliance-shared";
import { complianceLabel } from "@/lib/compliance/catalog";
import { canExportDotPackage, complianceExportUrl, expiringDocumentsCsv } from "@/lib/compliance-ui";
import { formatDateUTC } from "@/lib/date-utils";
import { useExpiringDocuments } from "@/lib/hooks/use-compliance";
import { useMe } from "@/lib/hooks/use-me";
import { downloadCsv } from "@/lib/table-export";

/** D6/L4-F6: the tab an ExpiringDocumentsTable subject click should open on
 *  the SAME /compliance page — never a same-route `<Link>` (the useUrlState
 *  hydrate gap: a client navigation to the same segment fires neither the
 *  mount nor the popstate hydrate effect, so `?tab=company` changed the URL
 *  and nothing else). `id` is the driverId for a "drivers" open, or
 *  "Truck:<id>" / "Trailer:<id>" (compliance-section.tsx's encodeUnitValue)
 *  for a "units" open — FLT-1 v1's Units tab, spec §4.4. */
export type OnOpenComplianceSubject = (tab: "company" | "drivers" | "units", id?: string) => void;

function buildColumns(
  canExport: boolean,
  onOpenSubject?: OnOpenComplianceSubject
): ColumnDef<ExpiringDocumentRow, unknown>[] {
  const columns: ColumnDef<ExpiringDocumentRow, unknown>[] = [
  {
    accessorKey: "subjectName",
    header: "Subject",
    meta: {
      mobilePriority: 1,
      export: (row) => row.subjectName,
    },
    // C-63: the name the owner says out loud, never a cuid — a Button (never
    // a same-route Link, D6/L4-F6) switches this SAME page to the Drivers,
    // Units or Company tab rather than firing a client navigation the URL
    // hydrate effect can't observe.
    cell: ({ row }) => {
      const subject = row.original;
      if (subject.subjectType === "Driver") {
        return (
          <Button
            variant="link"
            className="h-auto gap-2 p-0 font-medium"
            onClick={() => onOpenSubject?.("drivers", subject.subjectId)}
          >
            <DriverDot driverId={subject.subjectId} />
            {subject.subjectName}
          </Button>
        );
      }
      if (subject.subjectType === "Truck" || subject.subjectType === "Trailer") {
        return (
          <Button
            variant="link"
            className="h-auto p-0 font-medium"
            onClick={() => onOpenSubject?.("units", `${subject.subjectType}:${subject.subjectId}`)}
          >
            {subject.subjectName}
          </Button>
        );
      }
      return (
        <Button variant="link" className="h-auto p-0 font-medium" onClick={() => onOpenSubject?.("company")}>
          {subject.subjectName}
        </Button>
      );
    },
  },
  {
    accessorKey: "category",
    header: "Document",
    meta: {
      mobilePriority: 2,
      export: (row) => complianceLabel(row.subjectType, row.category) ?? row.category,
    },
    cell: ({ row }) => (
      <Badge variant="neutral">
        {complianceLabel(row.original.subjectType, row.original.category) ?? row.original.category}
      </Badge>
    ),
  },
  {
    accessorKey: "expirationDate",
    header: "Expiration",
    meta: { export: (row) => row.expirationDate },
    cell: ({ row }) => formatDateUTC(row.original.expirationDate),
  },
  {
    accessorKey: "daysLeft",
    // ExpiringDocumentRow.leadDays (§10 render checklist): the header names
    // the fact that the colour threshold is PER CATEGORY, not a flat 30 days
    // — the same C-31 distinction the badge/dashboard's scope=due fix makes.
    header: () => (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="cursor-help underline decoration-dotted underline-offset-2">Days left</span>
        </TooltipTrigger>
        <TooltipContent>Coloured against this row&apos;s OWN category threshold, not a flat 30 days.</TooltipContent>
      </Tooltip>
    ),
    meta: { mobilePriority: 3, export: (row) => row.daysLeft },
    cell: ({ row }) => {
      const { daysLeft, due, leadDays } = row.original;
      // Per-row threshold (row.due, server-resolved from settings-contract.ts
      // — never re-derived from the flat EXPIRING_SOON_DAYS constant here).
      const state = rowExpiryState(daysLeft, due);
      return (
        <div className="flex items-center gap-1.5">
          <Badge variant={state === "expired" ? "error" : state === "expiring" ? "warning" : "neutral"}>
            {daysLeft < 0 ? `${Math.abs(daysLeft)}d expired` : daysLeft === 0 ? "Today" : `${daysLeft}d`}
          </Badge>
          {/* C4/L4-F3: the wire-typed leadDays that made THIS row's `due`
           *  answer, rendered — not just computed, typed, tested and unread. */}
          <span className="text-xs text-muted-foreground">alerts at {leadDays}d</span>
        </div>
      );
    },
  },
  {
    accessorKey: "hasFile",
    header: "File",
    meta: { mobileHidden: true, export: (row) => (row.hasFile ? "Attached" : "Metadata only") },
    cell: ({ row }) => (
      <span className="text-xs text-muted-foreground">
        {row.original.hasFile ? "Attached" : "Metadata only"}
      </span>
    ),
  },
  ];
  if (canExport) {
    columns.push({
      id: "dotPackage",
      header: "DOT package",
      enableSorting: false,
      meta: { mobileHidden: true, export: () => "" },
      cell: ({ row }) =>
        row.original.subjectType === "Driver" ? (
          <Button href={complianceExportUrl(row.original.subjectId)} variant="ghost" size="sm">
            <FileZip weight="bold" /> Download ZIP
          </Button>
        ) : null,
    });
  }
  return columns;
}

export function ExpiringDocumentsTable({
  days,
  includeInactive,
  onOpenSubject,
}: {
  days: number;
  includeInactive: boolean;
  /** D6/L4-F6: switches the OWNING ComplianceSection to the Drivers or
   *  Company tab. Omitted in any context this table renders without a
   *  tabbed parent (none exists today, but the prop stays optional). */
  onOpenSubject?: OnOpenComplianceSubject;
}) {
  const { data, isLoading, error, refetch } = useExpiringDocuments(days, includeInactive);
  const rows = data?.rows ?? [];
  const truncated = data?.truncated ?? false;
  const { data: me } = useMe();
  const columns = useMemo(
    () => buildColumns(canExportDotPackage(me?.role), onOpenSubject),
    [me?.role, onOpenSubject]
  );

  const exportRows = () => {
    downloadCsv(expiringDocumentsCsv(rows), "compliance-expiring-documents");
    if (truncated) {
      toast.warning(
        `Exported the ${rows.length} most-urgent documents — the full set exceeds the cap. Narrow the window for a complete export.`
      );
    } else {
      toast.success(`Exported ${rows.length} ${rows.length === 1 ? "document" : "documents"}`);
    }
  };

  return (
    <section aria-labelledby="expiring-documents-heading" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="expiring-documents-heading" className="text-lg font-semibold text-foreground">
            Expiring documents
          </h2>
          <p className="text-sm text-muted-foreground">
            Expired items and documents due within the selected window.
            {truncated ? (
              <span className="text-warning">
                {" "}Showing the {rows.length} most-urgent items — narrow the window to see the rest.
              </span>
            ) : null}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={exportRows} disabled={isLoading || Boolean(error)}>
          <DownloadSimple weight="bold" /> Export CSV
        </Button>
      </div>

      {isLoading ? (
        <Card className="p-0 overflow-hidden"><TableSkeleton rows={6} cols={5} /></Card>
      ) : error ? (
        <QueryError message={error.message} onRetry={() => void refetch()} />
      ) : (
        <Card className="p-0 overflow-hidden">
          <DataTable
            columns={columns}
            data={rows}
            getRowId={(row) => row.versionId}
            persistKey="compliance-expiring"
            initialSort={[{ id: "daysLeft", desc: false }]}
            showExport={false}
            emptyState={
              <EmptyState
                icon={FileText}
                title="No expiring documents"
                description={`Nothing is expired or due within ${days} days.`}
              />
            }
          />
        </Card>
      )}
    </section>
  );
}
