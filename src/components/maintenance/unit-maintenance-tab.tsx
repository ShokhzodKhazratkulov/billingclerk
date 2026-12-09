"use client";

/**
 * The unit page's Maintenance tab (FLT-2′; REF 216–247's "Maintenance
 * History" tab): the unit's shop cost by month of completion, its work
 * orders, and the New work order affordance pre-bound to this unit. Cost
 * numbers come from ONE reader (unitCostHistory); nothing is re-summed here.
 */
import { useState } from "react";
import { StatCard } from "@/components/stat-card";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { Plus } from "@/components/kit/icons";
import { KPISkeletonRow, QueryError, TableSkeleton } from "@/components/kit/query-state";
import { nullableStringCodec, useUrlState } from "@/lib/hooks/use-url-state";
import { useMe } from "@/lib/hooks/use-me";
import { useUnitCosts, useWorkOrders } from "@/lib/hooks/use-work-orders";
import type { FleetUnitKind } from "@/lib/fleet/validation";
import { canManageMaintenance } from "@/lib/maintenance/permissions";
import { totalLabel } from "@/lib/maintenance/view";
import { UnitSchedulesPanel } from "./unit-schedules-panel";
import { WorkOrderDrawer } from "./work-order-drawer";
import { WorkOrdersTable } from "./work-orders-table";

interface MonthRow { month: string; count: number; totalCents: number }
const monthColumns: ColumnDef<MonthRow>[] = [
  { accessorKey: "month", header: "Month", meta: { mobilePriority: 1, width: 120, export: (r) => r.month }, cell: ({ row }) => <span className="tabular-nums">{row.original.month}</span> },
  { accessorKey: "count", header: "Orders", meta: { width: 90, export: (r) => r.count }, cell: ({ row }) => <span className="tabular-nums">{row.original.count}</span> },
  { accessorKey: "totalCents", header: "Cost", meta: { mobilePriority: 2, width: 120, className: "text-right", cellClassName: "text-right", export: (r) => totalLabel(r.totalCents) }, cell: ({ row }) => <span className="tabular-nums">{totalLabel(row.original.totalCents)}</span> },
];

export function UnitMaintenanceTab({ kind, id }: { kind: FleetUnitKind; id: string }) {
  const { data: me } = useMe();
  const costs = useUnitCosts(kind, id, 12);
  const orders = useWorkOrders(kind === "truck" ? { truckId: id } : { trailerId: id });
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  useUrlState<string | null>("wo", openId, setOpenId, nullableStringCodec, { mode: "push", defaultValue: null });
  const canManage = canManageMaintenance(me?.role);

  return (
    <div className="space-y-6">
      <UnitSchedulesPanel kind={kind} id={id} />
      {costs.isLoading ? (
        <KPISkeletonRow count={3} className="2xl:grid-cols-3" />
      ) : costs.error ? (
        <QueryError message={costs.error.message} onRetry={() => void costs.refetch()} />
      ) : (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
          <StatCard label="Shop cost, 12 months" value={totalLabel(costs.data?.windowCents ?? 0)} hint={`${costs.data?.windowCount ?? 0} completed orders`} />
          <StatCard label="Lifetime shop cost" value={totalLabel(costs.data?.lifetimeCents ?? 0)} hint={`${costs.data?.lifetimeCount ?? 0} completed orders`} />
          <StatCard label="Open work orders" value={String(costs.data?.openCount ?? 0)} accent={costs.data && costs.data.openCount > 0 ? "warning" : undefined} />
        </div>
      )}
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Work orders</h3>
        {canManage ? <Button size="sm" onClick={() => { setOpenId(null); setCreating(true); }}><Plus weight="bold" /> New work order</Button> : null}
      </div>
      {orders.isLoading ? (
        <Card className="p-0 overflow-hidden"><TableSkeleton rows={3} cols={8} /></Card>
      ) : orders.error ? (
        <QueryError message={orders.error.message} onRetry={() => void orders.refetch()} />
      ) : (
        <Card className="p-0 overflow-hidden"><WorkOrdersTable rows={orders.data?.items ?? []} onOpen={(woId) => { setCreating(false); setOpenId(woId); }} persistKey="fleet-unit-work-orders" /></Card>
      )}
      {costs.data && costs.data.months.length > 0 ? (
        <>
          <h3 className="text-sm font-semibold">Cost by month (completed orders)</h3>
          <Card className="p-0 overflow-hidden">
            <DataTable columns={monthColumns} data={costs.data.months} getRowId={(r) => r.month} persistKey="fleet-unit-costs" initialSort={[{ id: "month", desc: true }]} />
          </Card>
        </>
      ) : null}
      {(creating || openId) && (
        <WorkOrderDrawer
          workOrderId={creating ? null : openId}
          open
          defaultUnit={{ kind, id }}
          onClose={() => { setCreating(false); setOpenId(null); }}
          onCreated={(woId) => { setCreating(false); setOpenId(woId); }}
        />
      )}
    </div>
  );
}
