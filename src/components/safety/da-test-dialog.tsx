"use client";

/**
 * Add / edit / void one drug & alcohol test (SAF-7). One safeParse against
 * the shared schema; the result defaults to Pending and needs a date to be
 * anything else — the same rule the writer and the DB CHECK enforce.
 */
import * as React from "react";
import { Modal, Select as AntdSelect } from "antd";
import { DatePicker } from "@/components/kit/date-picker";
import { Input } from "@/components/kit/input";
import { KitButton } from "@/components/kit/button";
import { Textarea } from "@/components/kit/textarea";
import { toast } from "@/components/kit/toast";
import { localCalendarDay } from "@/lib/date-utils";
import { daTestCreateSchema, daTestUpdateSchema } from "@/lib/drug-alcohol/validation";
import { DA_RESULTS, DA_RESULT_LABELS, DA_SUBSTANCES, DA_SUBSTANCE_LABELS, DA_TEST_TYPES, DA_TEST_TYPE_LABELS, type DaResult, type DaSubstance, type DaTestType } from "@/lib/drug-alcohol/vocabulary";
import { useDrivers } from "@/lib/hooks/use-loads";
import { useCreateDaTest, useUpdateDaTest, useVoidDaTest, type DaTestRow } from "@/lib/hooks/use-drug-alcohol";

const LABEL = "text-2xs font-medium text-muted-foreground uppercase tracking-wide";

export function daRefusalMessage(e: unknown): string {
  const m = (e as { message?: string })?.message ?? "Request failed";
  switch (m) {
    case "driver-not-found": return "That driver no longer exists.";
    case "accident-not-found": return "That accident no longer exists.";
    case "voided": return "This test is voided.";
    case "already-enrolled": return "That driver already has an open pool membership.";
    case "already-removed": return "That membership was already closed.";
    case "result-date-mismatch": return "A result needs its date; a pending test has none.";
    default: return m;
  }
}

function VoidForm({ test, onClose }: { test: DaTestRow; onClose: () => void }) {
  const [reason, setReason] = React.useState("");
  const voidTest = useVoidDaTest(test.id, { onSuccess: () => { toast.success("Test voided"); onClose(); }, onError: (e) => toast.error(daRefusalMessage(e)) });
  return (
    <div className="mt-4 rounded-md border border-destructive/40 p-3 space-y-2">
      <p className="text-xs text-muted-foreground">Voiding keeps the row as history and drops it from every status. Say why.</p>
      <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Entered against the wrong driver" aria-label="Void reason" />
      <KitButton variant="destructive" size="sm" disabled={reason.trim() === ""} isLoading={voidTest.isPending} onClick={() => voidTest.mutate({ reason: reason.trim() })}>Void test</KitButton>
    </div>
  );
}

export function DaTestDialog({ existing, defaultDriverId, open, onClose }: { existing: DaTestRow | null; defaultDriverId?: string; open: boolean; onClose: () => void }) {
  const { data: drivers = [] } = useDrivers();
  const [driverId, setDriverId] = React.useState(existing?.driverId ?? defaultDriverId ?? "");
  const [testType, setTestType] = React.useState<DaTestType>((existing?.testType as DaTestType | undefined) ?? "Random");
  const [substance, setSubstance] = React.useState<DaSubstance>((existing?.substance as DaSubstance | undefined) ?? "Both");
  const [orderedOn, setOrderedOn] = React.useState(existing ? existing.orderedOn.slice(0, 10) : localCalendarDay());
  const [collectedOn, setCollectedOn] = React.useState<string | null>(existing?.collectedOn?.slice(0, 10) ?? null);
  const [result, setResult] = React.useState<DaResult>((existing?.result as DaResult | undefined) ?? "Pending");
  const [resultOn, setResultOn] = React.useState<string | null>(existing?.resultOn?.slice(0, 10) ?? null);
  const [ccf, setCcf] = React.useState(existing?.ccfNumber ?? "");
  const [site, setSite] = React.useState(existing?.collectionSite ?? "");
  const [mro, setMro] = React.useState(existing?.mroName ?? "");
  const [notes, setNotes] = React.useState(existing?.notes ?? "");
  const [showVoid, setShowVoid] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const base = React.useId();
  const id = (k: string) => `${base}-${k}`;

  const create = useCreateDaTest({ onSuccess: () => { toast.success("Test recorded"); onClose(); }, onError: (e) => setError(daRefusalMessage(e)) });
  const update = useUpdateDaTest(existing?.id ?? "", { onSuccess: () => { toast.success("Saved"); onClose(); }, onError: (e) => setError(daRefusalMessage(e)) });
  const voided = Boolean(existing?.voidedAt);

  const submit = () => {
    setError(null);
    const body = { driverId, testType, substance, orderedOn, collectedOn, result, resultOn: result === "Pending" ? null : resultOn, ccfNumber: ccf, collectionSite: site, mroName: mro, notes };
    const parsed = (existing ? daTestUpdateSchema : daTestCreateSchema).safeParse(body);
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the fields."); return; }
    if (existing) update.mutate(body); else create.mutate(body);
  };
  const field = (key: string, label: string, control: React.ReactNode) => <div className="flex flex-col gap-1"><label htmlFor={id(key)} className={LABEL}>{label}</label>{control}</div>;
  const footer = [
    ...(existing && !voided ? [<KitButton key="void" variant="outline" onClick={() => setShowVoid((v) => !v)}>Void…</KitButton>] : []),
    <KitButton key="cancel" variant="outline" onClick={onClose}>Cancel</KitButton>,
    <KitButton key="save" onClick={submit} isLoading={create.isPending || update.isPending} disabled={voided}>{existing ? "Save" : "Record test"}</KitButton>,
  ];

  return (
    <Modal title={existing ? `Test · ${existing.driver.name}` : "Record a test"} open={open} onCancel={onClose} width={620} destroyOnHidden keyboard={false}
      wrapProps={{ onKeyDown: (e: React.KeyboardEvent) => { if (e.key !== "Escape") return; e.stopPropagation(); onClose(); } }} footer={footer}>
      <div className="space-y-3">
        {voided ? <p className="rounded-md border border-border bg-muted/40 p-2 text-xs text-muted-foreground">Voided: {existing?.voidReason}</p> : null}
        <div className="grid grid-cols-2 gap-3">
          {field("driver", "Driver", <AntdSelect id={id("driver")} value={driverId || undefined} onChange={(v) => setDriverId(v)} showSearch optionFilterProp="label" className="h-9" disabled={Boolean(existing) || Boolean(defaultDriverId)} options={drivers.map((d) => ({ value: d.id, label: d.name }))} placeholder="Driver" />)}
          {field("type", "Test type", <AntdSelect id={id("type")} value={testType} onChange={(v) => setTestType(v)} className="h-9" options={DA_TEST_TYPES.map((t) => ({ value: t, label: DA_TEST_TYPE_LABELS[t] }))} />)}
        </div>
        <div className="grid grid-cols-3 gap-3">
          {field("substance", "Panel", <AntdSelect id={id("substance")} value={substance} onChange={(v) => setSubstance(v)} className="h-9" options={DA_SUBSTANCES.map((s) => ({ value: s, label: DA_SUBSTANCE_LABELS[s] }))} />)}
          {field("ordered", "Ordered on", <DatePicker value={orderedOn} onChange={(v) => setOrderedOn(v ?? "")} ariaLabel="Ordered on" />)}
          {field("collected", "Collected on", <DatePicker value={collectedOn ?? undefined} onChange={(v) => setCollectedOn(v ?? null)} ariaLabel="Collected on" placeholder="—" />)}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {field("result", "Result", <AntdSelect id={id("result")} value={result} onChange={(v) => { setResult(v); if (v !== "Pending" && !resultOn) setResultOn(localCalendarDay()); }} className="h-9" options={DA_RESULTS.map((r) => ({ value: r, label: DA_RESULT_LABELS[r] }))} />)}
          {field("resultOn", "Result date", <DatePicker value={resultOn ?? undefined} onChange={(v) => setResultOn(v ?? null)} ariaLabel="Result date" placeholder={result === "Pending" ? "Pending" : "Required"} />)}
        </div>
        <div className="grid grid-cols-3 gap-3">
          {field("ccf", "CCF number", <Input id={id("ccf")} value={ccf} onChange={(e) => setCcf(e.target.value)} />)}
          {field("site", "Collection site", <Input id={id("site")} value={site} onChange={(e) => setSite(e.target.value)} />)}
          {field("mro", "MRO", <Input id={id("mro")} value={mro} onChange={(e) => setMro(e.target.value)} />)}
        </div>
        {field("notes", "Notes", <Textarea id={id("notes")} value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />)}
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {existing && showVoid && !voided ? <VoidForm test={existing} onClose={onClose} /> : null}
      </div>
    </Modal>
  );
}
