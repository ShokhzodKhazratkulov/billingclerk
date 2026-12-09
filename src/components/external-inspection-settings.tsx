"use client";
import { useId, useState } from "react";
import Link from "next/link";
import { Card } from "@/components/kit/card";
import { Button } from "@/components/kit/button";
import { Textarea } from "@/components/kit/textarea";
import { Input } from "@/components/kit/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { useMe } from "@/lib/hooks/use-me";
import { useExternalInspectionSettings, useSetExternalInspectionPolicy } from "@/lib/hooks/use-external-inspections";
import { INSPECTION_PROVIDERS, type InspectionProviderId } from "@/lib/external-inspection/providers";

export function InspectionProviderSelect({ value, onChange, disabled, id }: {
  value: string | null; onChange: (value: string) => void; disabled?: boolean; id?: string;
}) {
  return <Select value={value ?? undefined} onValueChange={onChange} disabled={disabled}>
    <SelectTrigger id={id} aria-label="Cargo inspection application"><SelectValue placeholder="Choose an inspection application" /></SelectTrigger>
    <SelectContent>
      <SelectItem value="native">Haulspan inspections</SelectItem>
      {INSPECTION_PROVIDERS.map((provider) => <SelectItem key={provider.id} value={provider.id}>{provider.name}</SelectItem>)}
    </SelectContent>
  </Select>;
}

export function ExternalInspectionSettings({ customerId }: { customerId: string }) {
  const { data: me } = useMe();
  const canEdit = me?.role === "owner" || me?.role === "admin";
  const query = useExternalInspectionSettings(canEdit);
  const mutation = useSetExternalInspectionPolicy();
  const [draft, setDraft] = useState<string | null>(null);
  const id = useId();
  const customer = query.data?.customers.find((row) => row.id === customerId);
  const current = customer?.cargoInspectionProviderId ?? "native";
  const value = draft ?? current;
  if (!canEdit) return null;
  return <Card className="gap-4 p-4">
    <div>
      <h3 className="text-sm font-semibold">Cargo inspection application</h3>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">Use this broker&apos;s required app for new loads. Drivers keep arrival, pickup and delivery updates in Haulspan.</p>
    </div>
    <label htmlFor={id} className="text-xs font-medium">Default for {customer?.name ?? "this customer"}</label>
    <InspectionProviderSelect id={id} value={value} onChange={setDraft} disabled={!customer || mutation.isPending} />
    <Button disabled={!customer || value === current || mutation.isPending} onClick={() => mutation.mutate({
      scope: "customer", customerId, providerId: value === "native" ? null : value as InspectionProviderId,
    }, { onSuccess: () => setDraft(null) })}>{mutation.isPending ? "Saving…" : "Save inspection application"}</Button>
    {query.isError || mutation.isError ? <p role="alert" className="text-sm text-danger">{mutation.error?.message ?? query.error?.message}</p> : null}
    {mutation.isSuccess ? <p role="status" className="text-xs text-muted-foreground">Saved for new work. Existing inspections keep their current requirements.</p> : null}
    <Link href="/external-inspections" className="text-xs text-primary underline underline-offset-4">Review external inspection follow-up</Link>
  </Card>;
}

export function ExternalLoadPolicyEditor({ loadId }: { loadId: string }) {
  const { data: me } = useMe();
  const mutation = useSetExternalInspectionPolicy();
  const [providerId, setProviderId] = useState<string | null>(null);
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const prefix = useId();
  if (me?.role !== "owner" && me?.role !== "admin") return null;
  return <Card className="gap-4 p-5">
    <h3 className="text-sm font-semibold">Set a new inspection override for this load</h3>
    <p className="text-xs leading-5 text-muted-foreground">This form creates a new override from the transport order. Nothing changes until you choose an application and save. An override can be saved only before driver work, inspections or a Trip becomes ready.</p>
    <label htmlFor={`${prefix}-provider`} className="text-xs font-medium">New inspection application</label>
    <InspectionProviderSelect id={`${prefix}-provider`} value={providerId} onChange={setProviderId} disabled={mutation.isPending} />
    <label htmlFor={`${prefix}-reference`} className="text-xs font-medium">External order reference for this override</label>
    <Input id={`${prefix}-reference`} value={reference} onChange={(event) => setReference(event.target.value)} maxLength={191} />
    <label htmlFor={`${prefix}-reason`} className="text-xs font-medium">Why does this load use this requirement?</label>
    <Textarea id={`${prefix}-reason`} value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} />
    <Button disabled={!providerId || !reason.trim() || mutation.isPending} onClick={() => {
      if (!providerId || !reason.trim()) return;
      mutation.mutate({ scope: "load", loadId, providerId: providerId === "native" ? null : providerId as InspectionProviderId,
        externalReference: reference.trim() || null, reason: reason.trim(),
      }, { onSuccess: () => { setProviderId(null); setReference(""); setReason(""); } });
    }}>{mutation.isPending ? "Saving…" : "Save load requirements"}</Button>
    {mutation.isError ? <p role="alert" className="text-sm text-danger">{mutation.error.message}</p> : null}
    {mutation.isSuccess ? <p role="status" className="text-sm text-muted-foreground">Load requirements saved.</p> : null}
  </Card>;
}
