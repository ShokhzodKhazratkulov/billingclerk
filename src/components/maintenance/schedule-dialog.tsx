"use client";

/**
 * Add / edit a preventive-maintenance schedule (FLT-4′; REF 259–268: the
 * Days/Miles pair with a live "next service"). Picking a catalog service
 * pre-fills its default intervals; the operator can change either or clear
 * one. Controlled draft + one safeParse against the shared schema (C-8:
 * zod-only modules + kit/antd).
 */
import * as React from "react";
import { Modal, Select as AntdSelect } from "antd";
import { DatePicker } from "@/components/kit/date-picker";
import { Input } from "@/components/kit/input";
import { KitButton } from "@/components/kit/button";
import { Textarea } from "@/components/kit/textarea";
import { toast } from "@/components/kit/toast";
import type { FleetUnitKind } from "@/lib/fleet/validation";
import { useCreateSchedule, useUpdateSchedule, type ScheduleWire } from "@/lib/hooks/use-maintenance-schedules";
import { workOrderRefusalMessage } from "@/lib/maintenance/refusal-message";
import { SERVICE_CATALOG, serviceSpec } from "@/lib/maintenance/service-catalog";
import { scheduleCreateSchema, scheduleUpdateSchema } from "@/lib/maintenance/schedules-validation";

const LABEL = "text-2xs font-medium text-muted-foreground uppercase tracking-wide";
const numOrNull = (v: string): number | null => (v.trim() === "" ? null : Number(v));

export function ScheduleDialog({ unit, existing, open, onClose }: {
  unit: { kind: FleetUnitKind; id: string }; existing: ScheduleWire | null; open: boolean; onClose: () => void;
}) {
  const [serviceKey, setServiceKey] = React.useState<string | undefined>(existing?.serviceKey);
  const [label, setLabel] = React.useState(existing?.label ?? "");
  const [miles, setMiles] = React.useState(existing?.intervalMiles === null || existing?.intervalMiles === undefined ? "" : String(existing.intervalMiles));
  const [days, setDays] = React.useState(existing?.intervalDays === null || existing?.intervalDays === undefined ? "" : String(existing.intervalDays));
  const [lastOn, setLastOn] = React.useState(existing?.lastServiceOn ? existing.lastServiceOn.slice(0, 10) : "");
  const [lastOdo, setLastOdo] = React.useState(existing?.lastServiceOdometer === null || existing?.lastServiceOdometer === undefined ? "" : String(existing.lastServiceOdometer));
  const [notes, setNotes] = React.useState(existing?.notes ?? "");
  const [error, setError] = React.useState<string | null>(null);
  const base = React.useId();
  const id = (k: string) => `${base}-${k}`;

  const create = useCreateSchedule({ onSuccess: () => { toast.success("Schedule added"); onClose(); }, onError: (e) => setError(workOrderRefusalMessage(e)) });
  const update = useUpdateSchedule({ onSuccess: () => { toast.success("Schedule saved"); onClose(); }, onError: (e) => setError(workOrderRefusalMessage(e)) });

  const pickService = (key: string | undefined) => {
    setServiceKey(key);
    const spec = key ? serviceSpec(key) : null;
    if (spec && !existing) {
      setMiles(spec.service.defaultIntervalMiles ? String(spec.service.defaultIntervalMiles) : "");
      setDays(spec.service.defaultIntervalDays ? String(spec.service.defaultIntervalDays) : "");
    }
  };

  const submit = () => {
    setError(null);
    const common = { serviceKey: serviceKey ?? "", label, intervalMiles: numOrNull(miles), intervalDays: numOrNull(days), lastServiceOn: lastOn || null, lastServiceOdometer: numOrNull(lastOdo), notes };
    if (existing) {
      const parsed = scheduleUpdateSchema.safeParse(common);
      if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the fields."); return; }
      update.mutate({ id: existing.id, patch: common });
    } else {
      const parsed = scheduleCreateSchema.safeParse({ ...common, truckId: unit.kind === "truck" ? unit.id : null, trailerId: unit.kind === "trailer" ? unit.id : null });
      if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the fields."); return; }
      create.mutate({ ...common, truckId: unit.kind === "truck" ? unit.id : null, trailerId: unit.kind === "trailer" ? unit.id : null });
    }
  };

  const options = SERVICE_CATALOG.map((g) => ({ label: g.label, options: g.services.filter((s) => !s.retired).map((s) => ({ value: s.key, label: s.label })) }));
  const busy = create.isPending || update.isPending;
  const field = (key: string, labelText: string, control: React.ReactNode) => (
    <div className="flex flex-col gap-1"><label htmlFor={id(key)} className={LABEL}>{labelText}</label>{control}</div>
  );

  return (
    <Modal
      title={existing ? "Edit schedule" : "Add preventive maintenance"}
      open={open}
      onCancel={onClose}
      width={520}
      destroyOnHidden
      keyboard={false}
      wrapProps={{ onKeyDown: (e: React.KeyboardEvent) => { if (e.key !== "Escape") return; e.stopPropagation(); onClose(); } }}
      footer={[
        <KitButton key="cancel" variant="outline" onClick={onClose}>Cancel</KitButton>,
        <KitButton key="save" onClick={submit} isLoading={busy}>{existing ? "Save" : "Add schedule"}</KitButton>,
      ]}
    >
      <div className="space-y-3">
        {field("service", "Service", (
          <AntdSelect id={id("service")} value={serviceKey} onChange={pickService} showSearch optionFilterProp="label" placeholder="Pick a catalog service" className="h-9" options={options} disabled={Boolean(existing)} />
        ))}
        {field("label", "Label (optional)", <Input id={id("label")} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Front axle only" />)}
        <div className="grid grid-cols-2 gap-3">
          {field("miles", "Every … miles", <Input id={id("miles")} type="number" min={1} value={miles} onChange={(e) => setMiles(e.target.value)} placeholder="25000" />)}
          {field("days", "Every … days", <Input id={id("days")} type="number" min={1} value={days} onChange={(e) => setDays(e.target.value)} placeholder="180" />)}
        </div>
        <p className="text-xs text-muted-foreground">Days, miles, or both — whichever comes first is due. Miles need an odometer reading: a DVIR, a completed work order, or the unit&apos;s typed odometer.</p>
        <div className="grid grid-cols-2 gap-3">
          {field("lastOn", "Last serviced on", <DatePicker value={lastOn || undefined} onChange={(v) => setLastOn(v ?? "")} ariaLabel="Last serviced on" />)}
          {field("lastOdo", "Odometer at last service", <Input id={id("lastOdo")} type="number" min={0} value={lastOdo} onChange={(e) => setLastOdo(e.target.value)} />)}
        </div>
        {field("notes", "Notes", <Textarea id={id("notes")} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />)}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      </div>
    </Modal>
  );
}
