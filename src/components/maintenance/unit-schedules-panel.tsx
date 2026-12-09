"use client";

/**
 * A unit's preventive-maintenance schedules (FLT-4′): the list with each
 * schedule's DERIVED status (schedules-derive.ts, rendered through the
 * shared ScheduleStateBadge/nextDuePhrase), Mark serviced, Edit, Retire,
 * and Add. Write affordances are DRAWN for manage roles; routes re-check.
 */
import { useState } from "react";
import { Modal } from "antd";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { DatePicker } from "@/components/kit/date-picker";
import { Input } from "@/components/kit/input";
import { KitButton } from "@/components/kit/button";
import { Plus } from "@/components/kit/icons";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import { toast } from "@/components/kit/toast";
import { useConfirm } from "@/components/kit/confirm";
import { formatDateUTC, localCalendarDay } from "@/lib/date-utils";
import type { FleetUnitKind } from "@/lib/fleet/validation";
import { useMe } from "@/lib/hooks/use-me";
import { useMaintenanceSchedules, useMarkScheduleServiced, useUpdateSchedule, type ScheduleWire } from "@/lib/hooks/use-maintenance-schedules";
import { canManageMaintenance } from "@/lib/maintenance/permissions";
import { workOrderRefusalMessage } from "@/lib/maintenance/refusal-message";
import { serviceLabel } from "@/lib/maintenance/service-catalog";
import { ScheduleDialog } from "./schedule-dialog";
import { ScheduleStateBadge, nextDuePhrase, readingPhrase } from "./schedule-status";

function intervalLabel(s: ScheduleWire): string {
  const parts: string[] = [];
  if (s.intervalMiles) parts.push(`${s.intervalMiles.toLocaleString()} mi`);
  if (s.intervalDays) parts.push(`${s.intervalDays} d`);
  return parts.join(" / ");
}

function ServicedDialog({ schedule, onClose }: { schedule: ScheduleWire; onClose: () => void }) {
  const [day, setDay] = useState(localCalendarDay());
  const [odo, setOdo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const mark = useMarkScheduleServiced({ onSuccess: () => { toast.success("Marked serviced"); onClose(); }, onError: (e) => setError(workOrderRefusalMessage(e)) });
  return (
    <Modal title={`Mark serviced — ${serviceLabel(schedule.serviceKey)}`} open onCancel={onClose} width={440} destroyOnHidden keyboard={false}
      wrapProps={{ onKeyDown: (e: React.KeyboardEvent) => { if (e.key !== "Escape") return; e.stopPropagation(); onClose(); } }}
      footer={[
        <KitButton key="c" variant="outline" onClick={onClose}>Cancel</KitButton>,
        <KitButton key="s" isLoading={mark.isPending} onClick={() => mark.mutate({ id: schedule.id, input: { servicedOn: day, odometer: odo.trim() === "" ? null : Number(odo) } })}>Save</KitButton>,
      ]}>
      <div className="space-y-3">
        <div className="flex flex-col gap-1"><span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">Serviced on</span><DatePicker value={day} onChange={(v) => setDay(v ?? "")} ariaLabel="Serviced on" /></div>
        <div className="flex flex-col gap-1"><label htmlFor="sched-odo" className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">Odometer (miles, optional)</label><Input id="sched-odo" type="number" min={0} value={odo} onChange={(e) => setOdo(e.target.value)} /></div>
        <p className="text-xs text-muted-foreground">Prefer completing a work order with this service on a line — it records the cost and sets this baseline automatically.</p>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      </div>
    </Modal>
  );
}

export function UnitSchedulesPanel({ kind, id }: { kind: FleetUnitKind; id: string }) {
  const { data: me } = useMe();
  const confirm = useConfirm();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ScheduleWire | null>(null);
  const [servicing, setServicing] = useState<ScheduleWire | null>(null);
  const query = useMaintenanceSchedules(kind === "truck" ? { truckId: id } : { trailerId: id });
  const update = useUpdateSchedule({ onSuccess: () => toast.success("Schedule retired"), onError: (e) => toast.error(workOrderRefusalMessage(e)) });
  const canManage = canManageMaintenance(me?.role);

  const columns: ColumnDef<ScheduleWire>[] = [
    { id: "service", header: "Service", accessorFn: (r) => serviceLabel(r.serviceKey), meta: { mobilePriority: 1, width: 240, export: (r) => serviceLabel(r.serviceKey) },
      cell: ({ row }) => <span className="flex flex-col"><span>{serviceLabel(row.original.serviceKey).split(" · ")[1] ?? row.original.serviceKey}</span>{row.original.label ? <span className="text-xs text-muted-foreground">{row.original.label}</span> : null}</span> },
    { id: "interval", header: "Every", accessorFn: (r) => r.intervalMiles ?? r.intervalDays ?? 0, meta: { width: 120, export: (r) => intervalLabel(r) }, cell: ({ row }) => <span className="tabular-nums">{intervalLabel(row.original)}</span> },
    { id: "last", header: "Last service", accessorFn: (r) => r.lastServiceOn ?? "", meta: { width: 180, mobileHidden: true, export: (r) => r.lastServiceOn ?? "" },
      cell: ({ row }) => row.original.lastServiceOn ? <span className="text-sm">{formatDateUTC(row.original.lastServiceOn)}{row.original.lastServiceOdometer !== null ? ` · ${row.original.lastServiceOdometer.toLocaleString()} mi` : ""}{row.original.lastWorkOrder ? <span className="block text-xs text-muted-foreground">{row.original.lastWorkOrder.number}</span> : null}</span> : <span className="text-muted-foreground">—</span> },
    { id: "next", header: "Next due", accessorFn: (r) => r.status.daysRemaining ?? r.status.milesRemaining ?? 0, meta: { mobilePriority: 2, width: 240, export: (r) => nextDuePhrase(r.status) },
      cell: ({ row }) => <span className="flex flex-col"><span>{nextDuePhrase(row.original.status)}</span>{readingPhrase(row.original.status) ? <span className="text-xs text-muted-foreground">Reading {readingPhrase(row.original.status)}</span> : null}</span> },
    { id: "state", header: "Status", accessorFn: (r) => r.status.state, meta: { mobilePriority: 3, width: 120, export: (r) => r.status.state }, cell: ({ row }) => <ScheduleStateBadge state={row.original.status.state} /> },
    ...(canManage ? [{
      id: "actions", header: "", meta: { width: 220 },
      cell: ({ row }) => (
        <span className="flex gap-1">
          <Button size="xs" variant="outline" onClick={() => setServicing(row.original)}>Mark serviced</Button>
          <Button size="xs" variant="ghost" onClick={() => setEditing(row.original)}>Edit</Button>
          <Button size="xs" variant="ghost" onClick={async () => { if (await confirm({ title: "Retire this schedule?", body: "It stops counting toward maintenance due. The same service can be scheduled again later.", confirmLabel: "Retire" })) update.mutate({ id: row.original.id, patch: { active: false } }); }}>Retire</Button>
        </span>
      ),
    } satisfies ColumnDef<ScheduleWire>] : []),
  ];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Preventive maintenance</h3>
        {canManage ? <Button size="sm" variant="outline" onClick={() => setAdding(true)}><Plus weight="bold" /> Add schedule</Button> : null}
      </div>
      {query.isLoading ? (
        <Card className="p-0 overflow-hidden"><TableSkeleton rows={2} cols={6} /></Card>
      ) : query.error ? (
        <QueryError message={query.error.message} onRetry={() => void query.refetch()} />
      ) : (
        <Card className="p-0 overflow-hidden">
          <DataTable columns={columns} data={query.data?.items ?? []} getRowId={(r) => r.id} persistKey={`fleet-unit-schedules-${kind}`}
            emptyState={<p className="p-4 text-sm text-muted-foreground">No schedules yet{canManage ? " — add oil changes, DOT annuals, tire rotations and the like, by miles or by days." : "."}</p>} />
        </Card>
      )}
      {adding ? <ScheduleDialog unit={{ kind, id }} existing={null} open onClose={() => setAdding(false)} /> : null}
      {editing ? <ScheduleDialog unit={{ kind, id }} existing={editing} open onClose={() => setEditing(null)} /> : null}
      {servicing ? <ServicedDialog schedule={servicing} onClose={() => setServicing(null)} /> : null}
    </div>
  );
}
