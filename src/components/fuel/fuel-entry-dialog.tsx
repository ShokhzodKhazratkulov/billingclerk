"use client";

/**
 * Add / edit one fuel purchase. Gallons typed as a decimal (≤ 3 places) →
 * integer thousandths; total typed in dollars → integer cents through
 * money.ts toCentsStrict (garbage refused at the edge, C-5). One safeParse
 * against the shared schema. Void lives here too (admin/accountant).
 */
import * as React from "react";
import { Modal, Select as AntdSelect, Checkbox as AntdCheckbox } from "antd";
import { DatePicker } from "@/components/kit/date-picker";
import { Input } from "@/components/kit/input";
import { KitButton } from "@/components/kit/button";
import { Textarea } from "@/components/kit/textarea";
import { toast } from "@/components/kit/toast";
import { useConfirm } from "@/components/kit/confirm";
import { localCalendarDay } from "@/lib/date-utils";
import { MoneyError, toCentsStrict, toDollars } from "@/lib/money";
import { formatGallons, parseGallonsToThousandths } from "@/lib/fuel/derive";
import { JURISDICTIONS } from "@/lib/fuel/jurisdictions";
import { fuelCreateSchema, fuelUpdateSchema } from "@/lib/fuel/validation";
import { FUEL_PRODUCTS, type FuelProduct } from "@/lib/fuel/vocabulary";
import { useDrivers } from "@/lib/hooks/use-loads";
import { useFleet } from "@/lib/hooks/use-fleet";
import { useMe } from "@/lib/hooks/use-me";
import { useCreateFuel, useUpdateFuel, useVoidFuel, type FuelRow } from "@/lib/hooks/use-fuel";

const LABEL = "text-2xs font-medium text-muted-foreground uppercase tracking-wide";
const canVoid = (role: string | undefined) => role === "owner" || role === "admin" || role === "accountant";

function fuelRefusalMessage(e: unknown): string {
  const m = (e as { message?: string })?.message ?? "Request failed";
  switch (m) {
    case "truck-not-found": return "That truck no longer exists or is retired.";
    case "driver-not-found": return "That driver no longer exists.";
    case "voided": return "This purchase is voided.";
    case "charged-back": return "This purchase has already been deducted on a settlement — its money, driver and chargeback flag are frozen.";
    default: return m;
  }
}

export function FuelEntryDialog({ existing, defaultTruckId, open, onClose }: { existing: FuelRow | null; defaultTruckId?: string; open: boolean; onClose: () => void }) {
  const { data: me } = useMe();
  const { data: fleet } = useFleet();
  const { data: drivers = [] } = useDrivers();
  const confirm = useConfirm();
  const [truckId, setTruckId] = React.useState(existing?.truckId ?? defaultTruckId ?? "");
  const [driverId, setDriverId] = React.useState<string | undefined>(existing?.driverId ?? undefined);
  const [purchasedOn, setPurchasedOn] = React.useState(existing ? existing.purchasedOn.slice(0, 10) : localCalendarDay());
  const [jurisdiction, setJurisdiction] = React.useState<string | undefined>(existing?.jurisdiction);
  const [product, setProduct] = React.useState<FuelProduct>((existing?.productType as FuelProduct | undefined) ?? "Diesel");
  const [gallons, setGallons] = React.useState(existing ? formatGallons(existing.gallonsThousandths).replace(/,/g, "") : "");
  const [total, setTotal] = React.useState(existing ? toDollars(existing.totalCents).toFixed(2) : "");
  const [odometer, setOdometer] = React.useState(existing?.odometer === null || existing?.odometer === undefined ? "" : String(existing.odometer));
  const [vendor, setVendor] = React.useState(existing?.vendorName ?? "");
  const [location, setLocation] = React.useState(existing?.location ?? "");
  const [cardRef, setCardRef] = React.useState(existing?.cardRef ?? "");
  const [receiptRef, setReceiptRef] = React.useState(existing?.receiptRef ?? "");
  const [chargeback, setChargeback] = React.useState(existing?.chargeback ?? false);
  const [notes, setNotes] = React.useState(existing?.notes ?? "");
  const [error, setError] = React.useState<string | null>(null);
  const base = React.useId();
  const id = (k: string) => `${base}-${k}`;

  const create = useCreateFuel({ onSuccess: () => { toast.success("Fuel purchase added"); onClose(); }, onError: (e) => setError(fuelRefusalMessage(e)) });
  const update = useUpdateFuel({ onSuccess: () => { toast.success("Saved"); onClose(); }, onError: (e) => setError(fuelRefusalMessage(e)) });
  const voidRow = useVoidFuel({ onSuccess: () => { toast.success("Purchase voided"); onClose(); }, onError: (e) => toast.error(fuelRefusalMessage(e)) });
  const frozen = Boolean(existing?.chargebackLineId);

  const submit = () => {
    setError(null);
    const gallonsThousandths = parseGallonsToThousandths(gallons);
    if (gallonsThousandths === null) { setError("Gallons must be a positive number with up to three decimals."); return; }
    let totalCents: number;
    try { totalCents = toCentsStrict(total); } catch (e) { setError(e instanceof MoneyError ? "Enter the total in dollars, e.g. 412.87" : String(e)); return; }
    const body = {
      truckId, driverId: driverId ?? null, purchasedOn, jurisdiction: jurisdiction ?? "", productType: product, gallonsThousandths, totalCents,
      odometer: odometer.trim() === "" ? null : Number(odometer), vendorName: vendor, location, cardRef, receiptRef, notes, chargeback,
    };
    if (existing) {
      const parsed = fuelUpdateSchema.safeParse(body);
      if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the fields."); return; }
      update.mutate({ id: existing.id, patch: body });
    } else {
      const parsed = fuelCreateSchema.safeParse(body);
      if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the fields."); return; }
      create.mutate(body);
    }
  };
  const field = (key: string, label: string, control: React.ReactNode) => <div className="flex flex-col gap-1"><label htmlFor={id(key)} className={LABEL}>{label}</label>{control}</div>;
  const footer = [
    ...(existing && !existing.voidedAt && canVoid(me?.role) && !frozen ? [
      <KitButton key="void" variant="destructive" onClick={async () => { if (await confirm({ title: "Void this purchase?", body: "It stays as history and drops out of every total, MPG and IFTA figure.", confirmLabel: "Void" })) voidRow.mutate({ id: existing.id, reason: null }); }}>Void</KitButton>,
    ] : []),
    <KitButton key="cancel" variant="outline" onClick={onClose}>Cancel</KitButton>,
    <KitButton key="save" onClick={submit} isLoading={create.isPending || update.isPending} disabled={Boolean(existing?.voidedAt)}>{existing ? "Save" : "Add purchase"}</KitButton>,
  ];

  return (
    <Modal title={existing ? `Fuel purchase · ${existing.truck.unitNumber}` : "Add fuel purchase"} open={open} onCancel={onClose} width={600} destroyOnHidden keyboard={false}
      wrapProps={{ onKeyDown: (e: React.KeyboardEvent) => { if (e.key !== "Escape") return; e.stopPropagation(); onClose(); } }} footer={footer}>
      <div className="space-y-3">
        {frozen ? <p className="rounded-md border border-border bg-muted/40 p-2 text-xs text-muted-foreground">Deducted on a settlement — money, driver and the chargeback flag are frozen; descriptive fields stay editable.</p> : null}
        <div className="grid grid-cols-2 gap-3">
          {field("truck", "Truck", <AntdSelect id={id("truck")} value={truckId || undefined} onChange={(v) => setTruckId(v)} showSearch optionFilterProp="label" className="h-9" disabled={Boolean(defaultTruckId) || frozen} options={(fleet?.trucks ?? []).map((t) => ({ value: t.id, label: t.unitNumber }))} placeholder="Truck" />)}
          {field("driver", "Driver (optional)", <AntdSelect id={id("driver")} value={driverId} onChange={(v) => setDriverId(v)} allowClear showSearch optionFilterProp="label" className="h-9" disabled={frozen} options={drivers.map((d) => ({ value: d.id, label: d.name }))} placeholder="Driver" />)}
        </div>
        <div className="grid grid-cols-3 gap-3">
          {field("date", "Purchased on", <DatePicker value={purchasedOn} onChange={(v) => setPurchasedOn(v ?? "")} ariaLabel="Purchased on" />)}
          {field("state", "State / province", <AntdSelect id={id("state")} value={jurisdiction} onChange={(v) => setJurisdiction(v)} showSearch className="h-9" options={JURISDICTIONS.map((j) => ({ value: j, label: j }))} placeholder="TX" />)}
          {field("product", "Product", <AntdSelect id={id("product")} value={product} onChange={(v) => setProduct(v)} className="h-9" options={FUEL_PRODUCTS.map((p) => ({ value: p, label: p }))} />)}
        </div>
        <div className="grid grid-cols-3 gap-3">
          {field("gallons", "Gallons", <Input id={id("gallons")} inputMode="decimal" value={gallons} onChange={(e) => setGallons(e.target.value)} placeholder="123.456" disabled={frozen} />)}
          {field("total", "Total ($)", <Input id={id("total")} inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} placeholder="412.87" disabled={frozen} />)}
          {field("odometer", "Odometer (mi)", <Input id={id("odometer")} type="number" min={0} value={odometer} onChange={(e) => setOdometer(e.target.value)} />)}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {field("vendor", "Vendor / truck stop", <Input id={id("vendor")} value={vendor} onChange={(e) => setVendor(e.target.value)} />)}
          {field("location", "City", <Input id={id("location")} value={location} onChange={(e) => setLocation(e.target.value)} />)}
          {field("card", "Card / last 4", <Input id={id("card")} value={cardRef} onChange={(e) => setCardRef(e.target.value)} />)}
          {field("receipt", "Receipt / transaction #", <Input id={id("receipt")} value={receiptRef} onChange={(e) => setReceiptRef(e.target.value)} />)}
        </div>
        <div className="flex items-center gap-2">
          <AntdCheckbox id={id("cb")} checked={chargeback} onChange={(e) => setChargeback(e.target.checked)} disabled={frozen} />
          <label htmlFor={id("cb")} className="text-sm">Charge back to the driver on the next settlement</label>
        </div>
        {field("notes", "Notes", <Textarea id={id("notes")} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />)}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      </div>
    </Modal>
  );
}
