"use client";

/**
 * Enter (or correct) one truck's miles in one jurisdiction for the quarter.
 * The number is TYPED from the trip sheet / ELD summary — the TMS has no
 * location authority and never derives it (plan §8 SAF-8). An upsert: the
 * same (truck, quarter, jurisdiction) corrects in place. One safeParse against
 * the shared schema; the route re-validates.
 */
import * as React from "react";
import { Modal, Select as AntdSelect } from "antd";
import { Input } from "@/components/kit/input";
import { KitButton } from "@/components/kit/button";
import { toast } from "@/components/kit/toast";
import { useConfirm } from "@/components/kit/confirm";
import { JURISDICTIONS, IFTA_NON_MEMBERS } from "@/lib/fuel/jurisdictions";
import { iftaEntryUpsertSchema } from "@/lib/ifta/validation";
import type { QuarterKey } from "@/lib/ifta/vocabulary";
import { useFleet } from "@/lib/hooks/use-fleet";
import { useDeleteIftaEntry, useUpsertIftaEntry, type IftaEntryRow } from "@/lib/hooks/use-ifta";

const LABEL = "text-2xs font-medium text-muted-foreground uppercase tracking-wide";

function iftaRefusalMessage(e: unknown): string {
  const m = (e as { message?: string })?.message ?? "Request failed";
  switch (m) {
    case "truck-not-found": return "That truck no longer exists.";
    case "not-found": return "That entry was already removed.";
    case "duplicate": return "Miles for that truck and jurisdiction were entered at the same time by someone else — reload and correct the row.";
    default: return m;
  }
}

export function IftaEntryDialog({ quarter, existing, open, onClose }: { quarter: QuarterKey; existing: IftaEntryRow | null; open: boolean; onClose: () => void }) {
  const { data: fleet } = useFleet();
  const confirm = useConfirm();
  const [truckId, setTruckId] = React.useState(existing?.truckId ?? "");
  const [jurisdiction, setJurisdiction] = React.useState<string | undefined>(existing?.jurisdiction);
  const [miles, setMiles] = React.useState(existing ? String(existing.totalMiles) : "");
  const [source, setSource] = React.useState(existing?.source ?? "");
  const [error, setError] = React.useState<string | null>(null);
  const base = React.useId();
  const id = (k: string) => `${base}-${k}`;

  const upsert = useUpsertIftaEntry({ onSuccess: () => { toast.success(existing ? "Miles corrected" : "Miles entered"); onClose(); }, onError: (e) => setError(iftaRefusalMessage(e)) });
  const remove = useDeleteIftaEntry({ onSuccess: () => { toast.success("Entry removed"); onClose(); }, onError: (e) => toast.error(iftaRefusalMessage(e)) });

  const submit = () => {
    setError(null);
    const parsed = iftaEntryUpsertSchema.safeParse({ truckId, quarter, jurisdiction: jurisdiction ?? "", totalMiles: miles.trim() === "" ? NaN : Number(miles), source });
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the fields."); return; }
    upsert.mutate({ truckId, quarter, jurisdiction: jurisdiction ?? "", totalMiles: Number(miles), source });
  };
  const field = (key: string, label: string, control: React.ReactNode) => <div className="flex flex-col gap-1"><label htmlFor={id(key)} className={LABEL}>{label}</label>{control}</div>;
  const footer = [
    ...(existing ? [
      <KitButton key="delete" variant="destructive" onClick={async () => { if (await confirm({ title: "Remove this entry?", body: "The jurisdiction's miles for this truck drop out of the quarter's worksheet.", confirmLabel: "Remove" })) remove.mutate({ id: existing.id }); }}>Remove</KitButton>,
    ] : []),
    <KitButton key="cancel" variant="outline" onClick={onClose}>Cancel</KitButton>,
    <KitButton key="save" onClick={submit} isLoading={upsert.isPending}>{existing ? "Save" : "Enter miles"}</KitButton>,
  ];
  const nonMember = jurisdiction ? IFTA_NON_MEMBERS.has(jurisdiction) : false;

  return (
    <Modal title={existing ? `${quarter} miles · ${existing.truck.unitNumber} · ${existing.jurisdiction}` : `Enter ${quarter} miles`} open={open} onCancel={onClose} width={520} destroyOnHidden keyboard={false}
      wrapProps={{ onKeyDown: (e: React.KeyboardEvent) => { if (e.key !== "Escape") return; e.stopPropagation(); onClose(); } }} footer={footer}>
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          {field("truck", "Truck", <AntdSelect id={id("truck")} value={truckId || undefined} onChange={(v) => setTruckId(v)} showSearch optionFilterProp="label" className="h-9" disabled={Boolean(existing)} options={(fleet?.trucks ?? []).map((t) => ({ value: t.id, label: t.unitNumber }))} placeholder="Truck" />)}
          {field("state", "Jurisdiction", <AntdSelect id={id("state")} value={jurisdiction} onChange={(v) => setJurisdiction(v)} showSearch className="h-9" disabled={Boolean(existing)} options={JURISDICTIONS.map((j) => ({ value: j, label: j }))} placeholder="TX" />)}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {field("miles", "Total miles in the quarter", <Input id={id("miles")} type="number" min={0} step={1} inputMode="numeric" value={miles} onChange={(e) => setMiles(e.target.value)} placeholder="12345" />)}
          {field("source", "Source (trip sheet, ELD report…)", <Input id={id("source")} value={source} onChange={(e) => setSource(e.target.value)} placeholder="ELD Q3 summary" />)}
        </div>
        {nonMember ? <p className="text-xs text-muted-foreground">{jurisdiction} is not an IFTA member — its miles are listed on the worksheet but never as taxable gallons.</p> : null}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      </div>
    </Modal>
  );
}
