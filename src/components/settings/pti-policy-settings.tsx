"use client";
import { useId, useState } from "react";
import { Button, Input, Select, Switch } from "antd";
import type { PtiPolicy } from "@/lib/pti-policy-contract";
import { useUpdatePtiSettings } from "@/lib/hooks/use-pti-settings";

type EditablePolicy = Omit<PtiPolicy, "version">;
export function PtiPolicySettings({ policy }: { policy: PtiPolicy }) {
  const mutation = useUpdatePtiSettings();
  const id = useId();
  // This is an intentional editable form draft, remounted by saved version.
  // Query data remains the server authority until the mutation succeeds.
  const [draft, setDraft] = useState<EditablePolicy>(() => ({ requirement: policy.requirement, frequency: policy.frequency, timeZone: policy.timeZone, weekStartsOn: policy.weekStartsOn, effectiveDate: policy.effectiveDate, beforeLoading: policy.beforeLoading, afterUnloading: policy.afterUnloading }));
  const change = <K extends keyof EditablePolicy>(key: K, value: EditablePolicy[K]) => setDraft((current) => ({ ...current, [key]: value }));
  return <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); mutation.mutate({ policy: draft }); }}>
    <div className="grid gap-5 sm:grid-cols-2">
      <label className="grid gap-2 text-sm" htmlFor={`${id}-requirement`}>Requirement<Select id={`${id}-requirement`} disabled={mutation.isPending} value={draft.requirement} onChange={(value) => change("requirement", value)} options={[{ value: "optional", label: "Optional" }, { value: "required", label: "Required before work continues" }]} /></label>
      <label className="grid gap-2 text-sm" htmlFor={`${id}-frequency`}>Routine schedule<Select id={`${id}-frequency`} disabled={mutation.isPending} value={draft.frequency} onChange={(value) => change("frequency", value)} options={[{ value: "daily", label: "Every working day" }, { value: "every2days", label: "Every other calendar day" }, { value: "weekly", label: "Weekly" }]} /></label>
      <label className="grid gap-2 text-sm" htmlFor={`${id}-timezone`}>Carrier timezone<Input id={`${id}-timezone`} required disabled={mutation.isPending} value={draft.timeZone} onChange={(event) => change("timeZone", event.target.value)} placeholder="America/New_York" /><span className="text-xs text-muted-foreground">A fixed IANA timezone. Crossing a timezone does not restart the inspection.</span></label>
      <label className="grid gap-2 text-sm" htmlFor={`${id}-date`}>Schedule effective date<Input id={`${id}-date`} type="date" required disabled={mutation.isPending} value={draft.effectiveDate} onChange={(event) => change("effectiveDate", event.target.value)} /><span className="text-xs text-muted-foreground">Anchors the two-day schedule.</span></label>
      <label className="grid gap-2 text-sm" htmlFor={`${id}-week`}>Weekly boundary<Select id={`${id}-week`} disabled={mutation.isPending} value={draft.weekStartsOn} onChange={(value) => change("weekStartsOn", value)} options={["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((label, value) => ({ label, value }))} /></label>
    </div>
    <div className="flex items-center justify-between gap-4"><span id={`${id}-before`}>Inspect before each loading operation</span><Switch aria-labelledby={`${id}-before`} disabled={mutation.isPending} checked={draft.beforeLoading} onChange={(value) => change("beforeLoading", value)} /></div>
    <div className="flex items-center justify-between gap-4"><span id={`${id}-after`}>Inspect after each unloading operation</span><Switch aria-labelledby={`${id}-after`} disabled={mutation.isPending} checked={draft.afterUnloading} onChange={(value) => change("afterUnloading", value)} /></div>
    <p className="text-xs leading-5 text-muted-foreground">One routine report completes the scheduled period for that driver and rig. Event inspections are additional only when enabled. New defects can always be reported. This schedule does not replace the driver’s duty to establish safe operating condition.</p>
    {mutation.isError ? <p role="alert" className="text-sm text-danger">{mutation.error.message}</p> : null}
    <Button htmlType="submit" type="primary" loading={mutation.isPending}>Save inspection schedule</Button>
  </form>;
}
