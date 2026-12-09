"use client";

/**
 * One work order's drawer (FLT-2′): create (no id) or detail. The header
 * facts, the actions row (availableWorkOrderActions — a MIRROR of the
 * writer's table, never the enforcement, C-2), the lines editor and the
 * defects handed to it. `totalCents` renders AS STORED.
 */
import { useState } from "react";
import { Drawer } from "antd";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { useConfirm } from "@/components/kit/confirm";
import { DatePicker } from "@/components/kit/date-picker";
import { Input } from "@/components/kit/input";
import { Printer } from "@/components/kit/icons";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/kit/select";
import { Textarea } from "@/components/kit/textarea";
import { toast } from "@/components/kit/toast";
import { formatDateUTC, localCalendarDay } from "@/lib/date-utils";
import type { FleetUnitKind } from "@/lib/fleet/validation";
import { useFleet } from "@/lib/hooks/use-fleet";
import { useMe } from "@/lib/hooks/use-me";
import {
  useCreateWorkOrder, useUpdateWorkOrder, useWorkOrder, useWorkOrderStatusAction, workOrderPrintHref, type WorkOrderDetail,
} from "@/lib/hooks/use-work-orders";
import { WORK_ORDER_ACTION_LABELS, actionFor, availableWorkOrderActions } from "@/lib/maintenance/actions";
import { workOrderRefusalMessage } from "@/lib/maintenance/refusal-message";
import { workOrderCreateSchema, workOrderUpdateSchema } from "@/lib/maintenance/validation";
import { totalLabel, workOrderStatusBadge, workOrderUnitHref, workOrderUnitLabel } from "@/lib/maintenance/view";
import { workOrderMutable, type WorkOrderAction } from "@/lib/maintenance/vocabulary";
import { WorkOrderDefects } from "./work-order-defects";
import { WorkOrderLinesEditor } from "./work-order-lines-editor";

const LABEL = "text-2xs font-medium text-muted-foreground uppercase tracking-wide";
const numberOrNull = (v: string): number | null => (v.trim() === "" ? null : Number(v));

function Field({ id, label, children }: { id?: string; label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className={LABEL}>{label}</label>
      {children}
    </div>
  );
}

export interface DefaultUnit { kind: FleetUnitKind; id: string }

function CreateBody({ defaultUnit, onCreated }: { defaultUnit?: DefaultUnit; onCreated: (id: string) => void }) {
  const { data: fleet } = useFleet();
  const [unit, setUnit] = useState(defaultUnit ? `${defaultUnit.kind}:${defaultUnit.id}` : "");
  const [openedOn, setOpenedOn] = useState(localCalendarDay());
  const [summary, setSummary] = useState("");
  const [odometer, setOdometer] = useState("");
  const [hours, setHours] = useState("");
  const [vendor, setVendor] = useState("");
  const [vendorInvoice, setVendorInvoice] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = useCreateWorkOrder({
    onSuccess: ({ order }) => { toast.success(`${order.number} opened`); onCreated(order.id); },
    onError: (e) => setError(workOrderRefusalMessage(e)),
  });
  const submit = () => {
    setError(null);
    const [kind, id] = unit.split(":");
    const parsed = workOrderCreateSchema.safeParse({
      truckId: kind === "truck" ? id : null,
      trailerId: kind === "trailer" ? id : null,
      openedOn, summary: summary.trim(),
      odometerAtOpen: numberOrNull(odometer), engineHoursAtOpen: numberOrNull(hours),
      vendorName: vendor, vendorInvoiceNumber: vendorInvoice, notes,
    });
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the fields."); return; }
    create.mutate(parsed.data);
  };
  return (
    <div className="space-y-3">
      <Field label="Unit">
        <Select value={unit} onValueChange={setUnit} disabled={Boolean(defaultUnit)}>
          <SelectTrigger aria-label="Unit"><SelectValue placeholder="Pick a truck or trailer" /></SelectTrigger>
          <SelectContent>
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
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Opened on"><DatePicker value={openedOn} onChange={(v) => setOpenedOn(v ?? "")} ariaLabel="Opened on" /></Field>
        <Field id="wo-summary" label="Summary"><Input id="wo-summary" value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="What needs doing" autoFocus /></Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field id="wo-odo" label="Odometer at open (mi)"><Input id="wo-odo" type="number" min={0} value={odometer} onChange={(e) => setOdometer(e.target.value)} /></Field>
        <Field id="wo-hours" label="Engine hours at open"><Input id="wo-hours" type="number" min={0} value={hours} onChange={(e) => setHours(e.target.value)} /></Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field id="wo-vendor" label="Vendor / shop"><Input id="wo-vendor" value={vendor} onChange={(e) => setVendor(e.target.value)} placeholder="In-house or the shop's name" /></Field>
        <Field id="wo-vinv" label="Vendor invoice #"><Input id="wo-vinv" value={vendorInvoice} onChange={(e) => setVendorInvoice(e.target.value)} /></Field>
      </div>
      <Field id="wo-notes" label="Notes"><Textarea id="wo-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex justify-end"><Button onClick={submit} isLoading={create.isPending}>Open work order</Button></div>
    </div>
  );
}

function HeaderEditor({ order, onDone }: { order: WorkOrderDetail; onDone: () => void }) {
  const [summary, setSummary] = useState(order.summary);
  const [vendor, setVendor] = useState(order.vendorName ?? "");
  const [vendorInvoice, setVendorInvoice] = useState(order.vendorInvoiceNumber ?? "");
  const [odometer, setOdometer] = useState(order.odometerAtOpen === null ? "" : String(order.odometerAtOpen));
  const [notes, setNotes] = useState(order.notes ?? "");
  const [error, setError] = useState<string | null>(null);
  const update = useUpdateWorkOrder(order.id, { onSuccess: () => { toast.success("Saved"); onDone(); }, onError: (e) => setError(workOrderRefusalMessage(e)) });
  const submit = () => {
    const parsed = workOrderUpdateSchema.safeParse({
      summary: summary.trim(), vendorName: vendor, vendorInvoiceNumber: vendorInvoice, odometerAtOpen: numberOrNull(odometer), notes,
    });
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the fields."); return; }
    update.mutate(parsed.data);
  };
  return (
    <div className="space-y-3 rounded-md border border-border p-3">
      <Field id="woe-summary" label="Summary"><Input id="woe-summary" value={summary} onChange={(e) => setSummary(e.target.value)} /></Field>
      <div className="grid grid-cols-3 gap-3">
        <Field id="woe-vendor" label="Vendor / shop"><Input id="woe-vendor" value={vendor} onChange={(e) => setVendor(e.target.value)} /></Field>
        <Field id="woe-vinv" label="Vendor invoice #"><Input id="woe-vinv" value={vendorInvoice} onChange={(e) => setVendorInvoice(e.target.value)} /></Field>
        <Field id="woe-odo" label="Odometer at open"><Input id="woe-odo" type="number" min={0} value={odometer} onChange={(e) => setOdometer(e.target.value)} /></Field>
      </div>
      <Field id="woe-notes" label="Notes"><Textarea id="woe-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex justify-end gap-2"><Button variant="outline" size="sm" onClick={onDone}>Cancel</Button><Button size="sm" onClick={submit} isLoading={update.isPending}>Save</Button></div>
    </div>
  );
}

function DetailBody({ id, role }: { id: string; role: string | undefined }) {
  const { data, isLoading, error } = useWorkOrder(id);
  const confirm = useConfirm();
  const [editing, setEditing] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [completedOn, setCompletedOn] = useState(localCalendarDay());
  const [odometerClose, setOdometerClose] = useState("");
  const [hoursClose, setHoursClose] = useState("");
  const [voiding, setVoiding] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const status = useWorkOrderStatusAction(id, {
    onSuccess: ({ order, repairedDefectIds }, vars) => {
      setCompleting(false); setVoiding(false);
      toast.success(vars.action === "complete" ? `${order.number} completed${repairedDefectIds.length ? ` — ${repairedDefectIds.length} defect${repairedDefectIds.length === 1 ? "" : "s"} repaired` : ""}` : `${order.number}: ${WORK_ORDER_ACTION_LABELS[vars.action].toLowerCase()}`);
    },
    onError: (e) => toast.error(workOrderRefusalMessage(e)),
  });
  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (error || !data) return <p className="text-sm text-danger">{error ? workOrderRefusalMessage(error) : "Not found"}</p>;
  const order = data.order;
  const badge = workOrderStatusBadge(order.status);
  const actions = availableWorkOrderActions({ status: order.status, role });
  const mutable = workOrderMutable(order.status) && (actionFor(actions, "complete").enabled || actionFor(actions, "start").enabled);
  const unitKind: FleetUnitKind = order.truckId ? "truck" : "trailer";
  const unitId = order.truckId ?? order.trailerId ?? "";
  const unitHref = workOrderUnitHref(order);
  const run = async (key: WorkOrderAction) => {
    if (key === "complete") { setCompleting(true); return; }
    if (key === "void") { setVoiding(true); return; }
    if (key === "reopen" && !(await confirm({ title: `Reopen ${order.number}?`, body: "The completion stamp is cleared; lines become editable again. Defects already repaired stay repaired.", confirmLabel: "Reopen" }))) return;
    status.mutate({ action: key });
  };
  const button = (key: WorkOrderAction, variant: "default" | "outline" | "destructive" = "outline") => {
    const a = actionFor(actions, key);
    if (!a.enabled && a.reason?.startsWith("Not available")) return null;
    return <Button key={key} size="sm" variant={variant} disabled={!a.enabled || status.isPending} title={a.reason ?? undefined} onClick={() => run(key)}>{WORK_ORDER_ACTION_LABELS[key]}</Button>;
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Badge variant={badge.variant}>{badge.label}</Badge>
            {unitHref ? <a className="text-sm font-medium hover:underline" href={unitHref}>{workOrderUnitLabel(order)}</a> : null}
          </div>
          <p className="text-sm">{order.summary}</p>
          <p className="text-xs text-muted-foreground">
            Opened {formatDateUTC(order.openedOn)}{order.completedOn ? ` · completed ${formatDateUTC(order.completedOn)}` : ""}
            {order.odometerAtOpen !== null ? ` · ${order.odometerAtOpen.toLocaleString()} mi at open` : ""}
            {order.odometerAtClose !== null ? ` · ${order.odometerAtClose.toLocaleString()} mi at close` : ""}
            {order.vendorName ? ` · ${order.vendorName}${order.vendorInvoiceNumber ? ` #${order.vendorInvoiceNumber}` : ""}` : ""}
          </p>
          {order.voidReason ? <p className="text-xs text-danger">Voided: {order.voidReason}</p> : null}
        </div>
        <div className="text-right">
          <p className={LABEL}>Total</p>
          <p className="money-display text-2xl">{totalLabel(order.totalCents)}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {button("start")}{button("complete", "default")}{button("reopen")}{button("void", "destructive")}
        {mutable ? <Button size="sm" variant="ghost" onClick={() => setEditing((v) => !v)}>{editing ? "Close editor" : "Edit details"}</Button> : null}
        <Button size="sm" variant="ghost" href={workOrderPrintHref(order.id)} target="_blank" rel="noreferrer"><Printer /> Print</Button>
      </div>
      {editing && mutable ? <HeaderEditor order={order} onDone={() => setEditing(false)} /> : null}
      {completing ? (
        <div className="space-y-3 rounded-md border border-border p-3">
          <div className="grid grid-cols-3 gap-3">
            <Field label="Completed on"><DatePicker value={completedOn} onChange={(v) => setCompletedOn(v ?? "")} ariaLabel="Completed on" /></Field>
            <Field id="wo-odo-close" label="Odometer at close (mi)"><Input id="wo-odo-close" type="number" min={0} value={odometerClose} onChange={(e) => setOdometerClose(e.target.value)} /></Field>
            <Field id="wo-hours-close" label="Engine hours at close"><Input id="wo-hours-close" type="number" min={0} value={hoursClose} onChange={(e) => setHoursClose(e.target.value)} /></Field>
          </div>
          <p className="text-xs text-muted-foreground">Completing repairs every open DVIR defect on this order and freezes the lines. The odometer you type here becomes the unit&apos;s latest service reading.</p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setCompleting(false)}>Cancel</Button>
            <Button size="sm" isLoading={status.isPending} onClick={() => status.mutate({ action: "complete", completedOn, odometerAtClose: numberOrNull(odometerClose), engineHoursAtClose: numberOrNull(hoursClose) })}>Complete work order</Button>
          </div>
        </div>
      ) : null}
      {voiding ? (
        <div className="space-y-3 rounded-md border border-border p-3">
          <Field id="wo-void-reason" label="Why is this order voided?"><Textarea id="wo-void-reason" rows={2} value={voidReason} onChange={(e) => setVoidReason(e.target.value)} /></Field>
          <p className="text-xs text-muted-foreground">The number {order.number} is never reused. A voided order counts in no cost roll-up.</p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setVoiding(false)}>Cancel</Button>
            <Button variant="destructive" size="sm" disabled={!voidReason.trim()} isLoading={status.isPending} onClick={() => status.mutate({ action: "void", voidReason: voidReason.trim() })}>Void</Button>
          </div>
        </div>
      ) : null}
      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Lines</h3>
        <WorkOrderLinesEditor workOrderId={order.id} lines={order.lines} mutable={mutable} />
      </section>
      <section className="space-y-2">
        <h3 className="text-sm font-semibold">DVIR defects</h3>
        <WorkOrderDefects workOrderId={order.id} unitKind={unitKind} unitId={unitId} defects={order.defects} mutable={mutable} />
      </section>
      {order.notes ? <section className="space-y-1"><h3 className="text-sm font-semibold">Notes</h3><p className="whitespace-pre-wrap text-sm">{order.notes}</p></section> : null}
    </div>
  );
}

export function WorkOrderDrawer({ workOrderId, open, onClose, onCreated, defaultUnit }: {
  workOrderId: string | null; open: boolean; onClose: () => void; onCreated: (id: string) => void; defaultUnit?: DefaultUnit;
}) {
  const { data: me } = useMe();
  const { data } = useWorkOrder(workOrderId);
  const title = workOrderId ? (data?.order.number ?? "Work order") : "New work order";
  return (
    <Drawer open={open} onClose={onClose} placement="right" width={640} title={title}>
      {workOrderId ? <DetailBody id={workOrderId} role={me?.role} /> : <CreateBody defaultUnit={defaultUnit} onCreated={onCreated} />}
    </Drawer>
  );
}
