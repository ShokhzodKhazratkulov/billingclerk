"use client";

/**
 * Onboarding steps 2 and 3: the Trip pay policy revision and the recurring
 * deductions. Both reuse the settings screens' own parsers so the bodies are
 * byte-identical to what those screens send — dollars cross to cents in
 * parseTripPolicyForm / deductionInput (C-5); the routes keep their gates
 * (pay policies are admin-only, so a dispatcher sees a note and skips).
 */
import * as React from "react";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { KitDatePicker } from "@/components/kit/date-picker";
import { Input } from "@/components/kit/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { DEDUCTION_CATEGORIES } from "@/lib/deduction-categories";
import { EMPTY_DEDUCTION_DRAFT, deductionInput, type DeductionDraft } from "@/lib/driver-onboarding";
import { useCreateRecurringDeduction, type RecurringDeduction } from "@/lib/hooks/use-deductions";
import { useMe } from "@/lib/hooks/use-me";
import { tripDriverPayFailure } from "@/lib/hooks/use-trip-compensation";
import { useReviseTripCompensationPolicy } from "@/lib/hooks/use-trip-compensation-policies";
import { formatUSD } from "@/lib/money";
import {
  EMPTY_TRIP_POLICY_FORM, TRIP_POLICY_BASIS_FIELDS, TRIP_POLICY_BASIS_HELP, TRIP_POLICY_BASIS_LABELS, TRIP_POLICY_RATE_LABELS, parseTripPolicyForm,
  type TripPolicyFormState, type TripPolicyRateField,
} from "@/lib/trips/compensation-policy-form";
import { canWriteTripPayPolicy } from "@/lib/trips/permissions";
import { COMPENSATION_BASES, type CompensationBasis } from "@/lib/trips/vocabulary";
import { Field } from "./driver-onboarding-wizard";

const RATE_KEY: Record<TripPolicyRateField, keyof TripPolicyFormState> = { percentBps: "percent", flatCents: "flat", perVehicleCents: "perVehicle", perMileCents: "perMile", perStopCents: "perStop" };

export function PayPolicyStep({ driverId, onDone }: { driverId: string; onDone: (saved: boolean) => void }) {
  const { data: me } = useMe();
  const [form, setForm] = React.useState<TripPolicyFormState>({ ...EMPTY_TRIP_POLICY_FORM, driverId });
  const [error, setError] = React.useState<string | null>(null);
  const revise = useReviseTripCompensationPolicy();
  const base = React.useId();
  const id = (k: string) => `${base}-${k}`;
  const patch = (p: Partial<TripPolicyFormState>) => { setForm((f) => ({ ...f, ...p })); setError(null); };
  if (!canWriteTripPayPolicy(me?.role)) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">Trip pay policies are set by owners and administrators (Settings → Trip operations). Until one exists, this driver&apos;s trip pay is entered manually; Direct loads keep using the driver pay % you just set.</p>
        <div className="flex justify-end"><Button onClick={() => onDone(false)}>Continue</Button></div>
      </div>
    );
  }
  const submit = async () => {
    const parsed = parseTripPolicyForm(form, Intl.DateTimeFormat().resolvedOptions().timeZone);
    if (!parsed.ok) { setError(parsed.message); return; }
    try { await revise.mutateAsync(parsed.payload); onDone(true); } catch (e) { setError(tripDriverPayFailure(e as Error)?.message ?? (e as Error).message); }
  };
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">What the driver earns on trip-executed loads. The driver pay % from the first step governs Direct loads; the two are never mixed.</p>
      <div className="grid grid-cols-2 gap-3">
        <Field id={id("basis")} label="Pay basis">
          <Select value={form.basis} onValueChange={(basis) => patch({ basis: basis as CompensationBasis })}>
            <SelectTrigger id={id("basis")} className="w-full h-9" aria-label="Pay basis"><SelectValue /></SelectTrigger>
            <SelectContent>{COMPENSATION_BASES.map((b) => <SelectItem key={b} value={b}>{TRIP_POLICY_BASIS_LABELS[b]}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <Field id={id("eff")} label="Effective from (blank = now)"><KitDatePicker id={id("eff")} ariaLabel="Policy effective from" value={form.effectiveDay || undefined} onChange={(v) => patch({ effectiveDay: v ?? "" })} /></Field>
        {TRIP_POLICY_BASIS_FIELDS[form.basis].map((field) => (
          <Field key={field} id={id(field)} label={`${TRIP_POLICY_RATE_LABELS[field]} ${field === "percentBps" ? "(percent)" : "(dollars)"}`}>
            <Input id={id(field)} inputMode="decimal" placeholder={field === "percentBps" ? "27.5" : "1,250.50"} value={form[RATE_KEY[field]]} onChange={(e) => patch({ [RATE_KEY[field]]: e.target.value })} />
          </Field>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{TRIP_POLICY_BASIS_HELP[form.basis]}</p>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onDone(false)} disabled={revise.isPending}>Skip for now</Button>
        <Button onClick={() => void submit()} disabled={revise.isPending}>Save policy &amp; continue</Button>
      </div>
    </div>
  );
}

export function DeductionsStep({ driverId, onDone }: { driverId: string; onDone: (count: number) => void }) {
  const [draft, setDraft] = React.useState<DeductionDraft>(EMPTY_DEDUCTION_DRAFT);
  const [created, setCreated] = React.useState<RecurringDeduction[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const create = useCreateRecurringDeduction();
  const base = React.useId();
  const id = (k: string) => `${base}-${k}`;
  const patch = (p: Partial<DeductionDraft>) => { setDraft((d) => ({ ...d, ...p })); setError(null); };
  const add = async () => {
    const parsed = deductionInput(draft);
    if (!parsed.ok) { setError(parsed.message); return; }
    try {
      const row = await create.mutateAsync({ driverId, ...parsed.input });
      setCreated((rows) => [...rows, row]);
      setDraft(EMPTY_DEDUCTION_DRAFT);
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">Amounts withheld on every settlement — occupational accident insurance, ELD, parking, a truck payment. Each row is saved as you add it.</p>
      {created.length > 0 ? (
        <ul className="divide-y rounded-md border text-sm">
          {created.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <span className="min-w-0 truncate">{r.description}{r.category ? <Badge variant="neutral" className="ml-2">{r.category}</Badge> : null}</span>
              <span className="tabular-nums text-muted-foreground">{r.flatCents > 0 ? `${formatUSD(r.flatCents)} flat` : ""}{r.flatCents > 0 && r.perMileCents > 0 ? " · " : ""}{r.perMileCents > 0 ? `${formatUSD(r.perMileCents)}/mi` : ""}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        <Field id={id("desc")} label="Description"><Input id={id("desc")} value={draft.description} onChange={(e) => patch({ description: e.target.value })} placeholder="Occupational accident insurance" /></Field>
        <Field id={id("cat")} label="Category">
          <Select value={draft.category} onValueChange={(category) => patch({ category })}>
            <SelectTrigger id={id("cat")} className="w-full h-9" aria-label="Deduction category"><SelectValue placeholder="Uncategorized" /></SelectTrigger>
            <SelectContent><SelectItem value="">Uncategorized</SelectItem>{DEDUCTION_CATEGORIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <Field id={id("flat")} label="Flat per settlement ($)"><Input id={id("flat")} inputMode="decimal" value={draft.flat} onChange={(e) => patch({ flat: e.target.value })} placeholder="125.00" /></Field>
        <Field id={id("mile")} label="Per mile ($)"><Input id={id("mile")} inputMode="decimal" value={draft.perMile} onChange={(e) => patch({ perMile: e.target.value })} placeholder="0.02" /></Field>
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={() => void add()} disabled={create.isPending}>Add deduction</Button>
        <Button onClick={() => onDone(created.length)} disabled={create.isPending}>{created.length === 0 ? "Skip for now" : "Continue"}</Button>
      </div>
    </div>
  );
}
