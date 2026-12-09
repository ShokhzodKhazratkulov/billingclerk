"use client";

/**
 * Add / edit / cancel one insurance policy (SAF-3). Money is typed in
 * dollars and becomes integer cents through money.ts toNonnegativeCents at the
 * edge (garbage refused, C-5); one safeParse against the shared schema.
 * Certificate holders are a small editable list on the policy.
 */
import * as React from "react";
import { Modal, Select as AntdSelect } from "antd";
import { DatePicker } from "@/components/kit/date-picker";
import { Input } from "@/components/kit/input";
import { Button, KitButton } from "@/components/kit/button";
import { Textarea } from "@/components/kit/textarea";
import { toast } from "@/components/kit/toast";
import { Plus, X } from "@/components/kit/icons";
import { localCalendarDay } from "@/lib/date-utils";
import { MoneyError, toNonnegativeCents, toDollars } from "@/lib/money";
import { policyCreateSchema, policyUpdateSchema, type CertificateHolder } from "@/lib/insurance/validation";
import { COVERAGE_KINDS, COVERAGE_KIND_LABELS, type CoverageKind } from "@/lib/insurance/vocabulary";
import { useCancelPolicy, useCreatePolicy, useUpdatePolicy, type PolicyRow } from "@/lib/hooks/use-insurance";

const LABEL = "text-2xs font-medium text-muted-foreground uppercase tracking-wide";
export function insuranceRefusalMessage(e: unknown): string {
  const m = (e as { message?: string })?.message ?? "Request failed";
  switch (m) {
    case "cancelled": return "This policy is cancelled and frozen.";
    case "term-invalid": return "The expiry must fall after the effective date (and a cancellation after the effective date).";
    default: return m;
  }
}
const dollars = (cents: number | null | undefined) => (cents === null || cents === undefined ? "" : toDollars(cents).toFixed(2));
function centsOrNull(v: string): number | null { return v.trim() === "" ? null : toNonnegativeCents(v); }

function CancelForm({ policy, onClose }: { policy: PolicyRow; onClose: () => void }) {
  const [cancelledOn, setCancelledOn] = React.useState(localCalendarDay());
  const [reason, setReason] = React.useState("");
  const cancel = useCancelPolicy(policy.id, { onSuccess: () => { toast.success("Policy cancelled"); onClose(); }, onError: (e) => toast.error(insuranceRefusalMessage(e)) });
  return (
    <div className="mt-4 rounded-md border border-destructive/40 p-3 space-y-2">
      <p className="text-xs text-muted-foreground">Cancelling keeps the policy as history and freezes it.</p>
      <div className="grid grid-cols-2 gap-3">
        <DatePicker value={cancelledOn} onChange={(v) => setCancelledOn(v ?? "")} ariaLabel="Cancelled on" />
        <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Replaced by a new carrier" aria-label="Cancellation reason" />
      </div>
      <KitButton variant="destructive" size="sm" disabled={reason.trim() === ""} isLoading={cancel.isPending} onClick={() => cancel.mutate({ cancelledOn, cancellationReason: reason.trim() })}>Cancel policy</KitButton>
    </div>
  );
}

export function PolicyDialog({ existing, open, onClose }: { existing: PolicyRow | null; open: boolean; onClose: () => void }) {
  const [kind, setKind] = React.useState<CoverageKind>((existing?.coverageKind as CoverageKind | undefined) ?? "AutoLiability");
  const [insurer, setInsurer] = React.useState(existing?.insurerName ?? "");
  const [number, setNumber] = React.useState(existing?.policyNumber ?? "");
  const [agentName, setAgentName] = React.useState(existing?.agentName ?? "");
  const [agentPhone, setAgentPhone] = React.useState(existing?.agentPhone ?? "");
  const [agentEmail, setAgentEmail] = React.useState(existing?.agentEmail ?? "");
  const [limit, setLimit] = React.useState(dollars(existing?.limitCents));
  const [aggregate, setAggregate] = React.useState(dollars(existing?.aggregateLimitCents));
  const [deductible, setDeductible] = React.useState(dollars(existing?.deductibleCents));
  const [premium, setPremium] = React.useState(dollars(existing?.premiumCents));
  const [effectiveOn, setEffectiveOn] = React.useState(existing ? existing.effectiveOn.slice(0, 10) : localCalendarDay());
  const [expiresOn, setExpiresOn] = React.useState(existing ? existing.expiresOn.slice(0, 10) : "");
  const [holders, setHolders] = React.useState<CertificateHolder[]>(existing?.certificateHolders ?? []);
  const [notes, setNotes] = React.useState(existing?.notes ?? "");
  const [showCancel, setShowCancel] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const base = React.useId();
  const id = (k: string) => `${base}-${k}`;
  const create = useCreatePolicy({ onSuccess: () => { toast.success("Policy added"); onClose(); }, onError: (e) => setError(insuranceRefusalMessage(e)) });
  const update = useUpdatePolicy(existing?.id ?? "", { onSuccess: () => { toast.success("Saved"); onClose(); }, onError: (e) => setError(insuranceRefusalMessage(e)) });
  const frozen = Boolean(existing?.cancelledOn);

  const submit = () => {
    setError(null);
    let money: { limitCents: number; aggregateLimitCents: number | null; deductibleCents: number | null; premiumCents: number | null };
    try { money = { limitCents: toNonnegativeCents(limit), aggregateLimitCents: centsOrNull(aggregate), deductibleCents: centsOrNull(deductible), premiumCents: centsOrNull(premium) }; }
    catch (e) { setError(e instanceof MoneyError ? "Enter money in dollars, e.g. 1000000.00" : String(e)); return; }
    const body = { coverageKind: kind, insurerName: insurer, policyNumber: number, agentName, agentPhone, agentEmail, ...money, effectiveOn, expiresOn, certificateHolders: holders, notes };
    const parsed = (existing ? policyUpdateSchema : policyCreateSchema).safeParse(body);
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the fields."); return; }
    if (existing) update.mutate(body); else create.mutate(body);
  };
  const field = (key: string, label: string, control: React.ReactNode) => <div className="flex flex-col gap-1"><label htmlFor={id(key)} className={LABEL}>{label}</label>{control}</div>;
  const setHolder = (i: number, patch: Partial<CertificateHolder>) => setHolders((h) => h.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const footer = [
    ...(existing && !frozen ? [<KitButton key="cancelPolicy" variant="outline" onClick={() => setShowCancel((v) => !v)}>Cancel policy…</KitButton>] : []),
    <KitButton key="close" variant="outline" onClick={onClose}>Close</KitButton>,
    <KitButton key="save" onClick={submit} isLoading={create.isPending || update.isPending} disabled={frozen}>{existing ? "Save" : "Add policy"}</KitButton>,
  ];
  return (
    <Modal title={existing ? `${COVERAGE_KIND_LABELS[kind]} · ${existing.policyNumber}` : "Add insurance policy"} open={open} onCancel={onClose} width={680} destroyOnHidden keyboard={false}
      wrapProps={{ onKeyDown: (e: React.KeyboardEvent) => { if (e.key !== "Escape") return; e.stopPropagation(); onClose(); } }} footer={footer}>
      <div className="space-y-3">
        {frozen ? <p className="rounded-md border border-border bg-muted/40 p-2 text-xs text-muted-foreground">Cancelled {existing?.cancelledOn?.slice(0, 10)}: {existing?.cancellationReason}</p> : null}
        <div className="grid grid-cols-3 gap-3">
          {field("kind", "Coverage", <AntdSelect id={id("kind")} value={kind} onChange={(v) => setKind(v)} className="h-9" disabled={frozen} options={COVERAGE_KINDS.map((k) => ({ value: k, label: COVERAGE_KIND_LABELS[k] }))} />)}
          {field("insurer", "Carrier", <Input id={id("insurer")} value={insurer} onChange={(e) => setInsurer(e.target.value)} disabled={frozen} />)}
          {field("number", "Policy number", <Input id={id("number")} value={number} onChange={(e) => setNumber(e.target.value)} disabled={frozen} />)}
        </div>
        <div className="grid grid-cols-4 gap-3">
          {field("limit", "Limit ($)", <Input id={id("limit")} inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="1000000.00" disabled={frozen} />)}
          {field("aggregate", "Aggregate ($)", <Input id={id("aggregate")} inputMode="decimal" value={aggregate} onChange={(e) => setAggregate(e.target.value)} disabled={frozen} />)}
          {field("deductible", "Deductible ($)", <Input id={id("deductible")} inputMode="decimal" value={deductible} onChange={(e) => setDeductible(e.target.value)} disabled={frozen} />)}
          {field("premium", "Annual premium ($)", <Input id={id("premium")} inputMode="decimal" value={premium} onChange={(e) => setPremium(e.target.value)} disabled={frozen} />)}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {field("effective", "Effective", <DatePicker value={effectiveOn} onChange={(v) => setEffectiveOn(v ?? "")} ariaLabel="Effective on" />)}
          {field("expires", "Expires", <DatePicker value={expiresOn || undefined} onChange={(v) => setExpiresOn(v ?? "")} ariaLabel="Expires on" placeholder="Required" />)}
        </div>
        <div className="grid grid-cols-3 gap-3">
          {field("agentName", "Agent", <Input id={id("agentName")} value={agentName} onChange={(e) => setAgentName(e.target.value)} disabled={frozen} />)}
          {field("agentPhone", "Agent phone", <Input id={id("agentPhone")} value={agentPhone} onChange={(e) => setAgentPhone(e.target.value)} disabled={frozen} />)}
          {field("agentEmail", "Agent email", <Input id={id("agentEmail")} value={agentEmail} onChange={(e) => setAgentEmail(e.target.value)} disabled={frozen} />)}
        </div>
        <div className="space-y-2">
          <div className="flex items-center justify-between"><span className={LABEL}>Certificate holders</span>{frozen ? null : <Button variant="ghost" size="sm" onClick={() => setHolders((h) => [...h, { name: "", address: null, issuedOn: null }])}><Plus /> Add holder</Button>}</div>
          {holders.length === 0 ? <p className="text-xs text-muted-foreground">Nobody has been issued a certificate on this policy.</p> : null}
          {holders.map((h, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_140px_auto] items-end gap-2">
              <Input value={h.name} onChange={(e) => setHolder(i, { name: e.target.value })} placeholder="Holder name" aria-label={`Holder ${i + 1} name`} disabled={frozen} />
              <Input value={h.address ?? ""} onChange={(e) => setHolder(i, { address: e.target.value })} placeholder="Address" aria-label={`Holder ${i + 1} address`} disabled={frozen} />
              <DatePicker value={h.issuedOn ?? undefined} onChange={(v) => setHolder(i, { issuedOn: v ?? null })} ariaLabel={`Holder ${i + 1} issued on`} placeholder="Issued" />
              {frozen ? <span /> : <Button variant="ghost" size="sm" aria-label={`Remove holder ${i + 1}`} onClick={() => setHolders((list) => list.filter((_, j) => j !== i))}><X /></Button>}
            </div>
          ))}
        </div>
        {field("notes", "Notes", <Textarea id={id("notes")} value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} disabled={frozen} />)}
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {existing && showCancel && !frozen ? <CancelForm policy={existing} onClose={onClose} /> : null}
      </div>
    </Modal>
  );
}
