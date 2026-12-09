"use client";

/**
 * The Work orders tab of /fleet (FLT-2′): filters, the register list, the
 * drawer. `?wo=<id>` is URL state (push mode) so a unit page's Maintenance
 * tab and the audit feed can deep-link one order. Write affordances are
 * DRAWN for manage roles only (permissions mirror); every route re-checks.
 */
import { useState } from "react";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Checkbox } from "@/components/kit/checkbox";
import { Plus } from "@/components/kit/icons";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/kit/select";
import { enumCodec, nullableStringCodec, useUrlState } from "@/lib/hooks/use-url-state";
import { useFleet } from "@/lib/hooks/use-fleet";
import { useMe } from "@/lib/hooks/use-me";
import { useWorkOrders } from "@/lib/hooks/use-work-orders";
import { canManageMaintenance } from "@/lib/maintenance/permissions";
import { WORK_ORDER_STATUSES, WORK_ORDER_STATUS_LABELS, type WorkOrderStatus } from "@/lib/maintenance/vocabulary";
import { WorkOrderDrawer } from "./work-order-drawer";
import { WorkOrdersTable } from "./work-orders-table";

type StatusFilter = WorkOrderStatus | "all";

export function WorkOrdersSection() {
  const { data: me } = useMe();
  const { data: fleet } = useFleet();
  const [status, setStatus] = useState<StatusFilter>("all");
  const [unit, setUnit] = useState("");
  const [includeVoided, setIncludeVoided] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  useUrlState("woStatus", status === "all" ? null : status, setStatus, enumCodec(WORK_ORDER_STATUSES));
  useUrlState<string | null>("wo", openId, setOpenId, nullableStringCodec, { mode: "push", defaultValue: null });

  const [unitKind, unitId] = unit.split(":");
  const query = useWorkOrders({
    ...(status === "all" ? {} : { status }),
    ...(unitKind === "truck" && unitId ? { truckId: unitId } : {}),
    ...(unitKind === "trailer" && unitId ? { trailerId: unitId } : {}),
    includeVoided,
  });
  const canManage = canManageMaintenance(me?.role);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <Select value={status} onValueChange={(v) => setStatus(v as StatusFilter)}>
            <SelectTrigger className="w-[180px]" aria-label="Status filter"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              {WORK_ORDER_STATUSES.map((s) => <SelectItem key={s} value={s}>{WORK_ORDER_STATUS_LABELS[s]}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={unit} onValueChange={setUnit}>
            <SelectTrigger className="w-[220px]" aria-label="Unit filter"><SelectValue placeholder="All units" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="">All units</SelectItem>
              <SelectGroup>
                <SelectLabel>Trucks</SelectLabel>
                {(fleet?.trucks ?? []).map((t) => <SelectItem key={t.id} value={`truck:${t.id}`}>{t.unitNumber}</SelectItem>)}
              </SelectGroup>
              <SelectGroup>
                <SelectLabel>Trailers</SelectLabel>
                {(fleet?.trailers ?? []).map((t) => <SelectItem key={t.id} value={`trailer:${t.id}`}>{t.unitNumber}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>
          <Checkbox id="wo-include-voided" checked={includeVoided} onCheckedChange={(c) => setIncludeVoided(c === true)} className="text-sm text-muted-foreground">
            Show voided
          </Checkbox>
        </div>
        {canManage ? (
          <Button onClick={() => { setOpenId(null); setCreating(true); }}><Plus weight="bold" /> New work order</Button>
        ) : null}
      </div>
      {query.isLoading ? (
        <Card className="p-0 overflow-hidden"><TableSkeleton rows={5} cols={8} /></Card>
      ) : query.error ? (
        <QueryError message={query.error.message} onRetry={() => void query.refetch()} />
      ) : (
        <>
          <Card className="p-0 overflow-hidden"><WorkOrdersTable rows={query.data?.items ?? []} onOpen={(id) => { setCreating(false); setOpenId(id); }} /></Card>
          {query.data?.nextCursor ? <p className="text-xs text-muted-foreground">Showing the newest 100 — narrow the filters to see older orders.</p> : null}
        </>
      )}
      {(creating || openId) && (
        <WorkOrderDrawer
          workOrderId={creating ? null : openId}
          open
          onClose={() => { setCreating(false); setOpenId(null); }}
          onCreated={(id) => { setCreating(false); setOpenId(id); }}
        />
      )}
    </div>
  );
}
