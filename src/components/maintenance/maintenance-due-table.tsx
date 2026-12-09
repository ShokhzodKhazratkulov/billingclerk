"use client";

/**
 * Org-wide maintenance attention (FLT-4′; REF §8 BORROW 2 — the same alert
 * in three places): every active schedule that is overdue or due soon, with
 * the unit as a link to its page. Mounted on the compliance page's Expiring
 * tab beside the documents; the /fleet strip counts the same rows.
 */
import Link from "next/link";
import { Card } from "@/components/kit/card";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import { useMaintenanceSchedules, type ScheduleWire } from "@/lib/hooks/use-maintenance-schedules";
import { serviceLabel } from "@/lib/maintenance/service-catalog";
import { needsAttention } from "@/lib/maintenance/schedules-derive";
import { ScheduleStateBadge, nextDuePhrase } from "./schedule-status";

function unitLabel(r: ScheduleWire): string {
  return r.truck ? `Truck ${r.truck.unitNumber}` : r.trailer ? `Trailer ${r.trailer.unitNumber}` : "—";
}
function unitHref(r: ScheduleWire): string {
  return r.truck ? `/fleet/truck/${encodeURIComponent(r.truck.id)}?tab=maintenance` : `/fleet/trailer/${encodeURIComponent(r.trailer?.id ?? "")}?tab=maintenance`;
}

const columns: ColumnDef<ScheduleWire>[] = [
  { id: "unit", header: "Unit", accessorFn: (r) => unitLabel(r), meta: { mobilePriority: 1, width: 150, export: (r) => unitLabel(r) },
    cell: ({ row }) => <Link href={unitHref(row.original)} className="font-medium hover:underline">{unitLabel(row.original)}</Link> },
  { id: "service", header: "Service", accessorFn: (r) => serviceLabel(r.serviceKey), meta: { mobilePriority: 2, width: 240, export: (r) => serviceLabel(r.serviceKey) }, cell: ({ row }) => serviceLabel(row.original.serviceKey) },
  { id: "next", header: "Next due", accessorFn: (r) => r.status.daysRemaining ?? r.status.milesRemaining ?? 0, meta: { width: 260, export: (r) => nextDuePhrase(r.status) }, cell: ({ row }) => nextDuePhrase(row.original.status) },
  { id: "state", header: "Status", accessorFn: (r) => r.status.state, meta: { mobilePriority: 3, width: 120, export: (r) => r.status.state }, cell: ({ row }) => <ScheduleStateBadge state={row.original.status.state} /> },
];

export function MaintenanceDueTable() {
  const query = useMaintenanceSchedules({});
  if (query.isLoading) return <Card className="p-0 overflow-hidden"><TableSkeleton rows={2} cols={4} /></Card>;
  if (query.error) return <QueryError message={query.error.message} onRetry={() => void query.refetch()} />;
  const rows = (query.data?.items ?? []).filter((r) => needsAttention(r.status.state));
  return (
    <Card className="p-0 overflow-hidden">
      <DataTable columns={columns} data={rows} getRowId={(r) => r.id} persistKey="compliance-maintenance-due"
        emptyState={<p className="p-4 text-sm text-muted-foreground">No preventive maintenance is due. Schedules live on each unit&apos;s Maintenance tab.</p>} />
    </Card>
  );
}
