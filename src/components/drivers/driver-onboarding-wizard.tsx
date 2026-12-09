"use client";

/**
 * Driver onboarding wizard (Wave D): one guided pass over the FOUR things a
 * new driver needs before their first settlement — the roster row, a Trip pay
 * policy, recurring deductions and the DQ file. Every step commits through
 * the route that already owns that write (POST /api/drivers, the pay-policy
 * revision, recurring deductions, compliance documents); the wizard adds no
 * server transition and cannot bypass a gate (C-2/C-31). Steps after the
 * first are optional and skippable; closing early keeps whatever was saved
 * and opens the profile, which shows what is still missing.
 */
import * as React from "react";
import { Modal, Steps } from "antd";
import { Button } from "@/components/kit/button";
import { Checkbox } from "@/components/kit/checkbox";
import { KitDatePicker } from "@/components/kit/date-picker";
import { Input } from "@/components/kit/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { FleetSelector } from "@/components/fleet-selector";
import { DEFAULT_COMPANY_KEEP, defaultCompanyKeep } from "@/lib/driver-margin";
import { ONBOARDING_STEPS, onboardingSummaryLines } from "@/lib/driver-onboarding";
import { useCreateDriver } from "@/lib/hooks/use-drivers";
import { companyCutToDriverPay, driverPayToCompanyCut, parseMarginPercent } from "@/lib/margin";
import { DeductionsStep, PayPolicyStep } from "./onboarding-pay-steps";
import { DqFileStep } from "./onboarding-dq-step";

const LABEL = "text-2xs font-medium text-muted-foreground uppercase tracking-wide";
const DRIVER_TYPES = ["Owner Operator", "Company Driver", "Lease Driver"] as const;

export function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return <div className="flex flex-col gap-1"><label htmlFor={id} className={LABEL}>{label}</label>{children}</div>;
}

interface DriverForm {
  name: string; phone: string; email: string; licenseNumber: string; type: string; hireDate: string;
  truckId: string; trailerId: string; driverPayPercent: string; weeklyCarCapacity: string; fuelChargebackDefault: boolean;
}
const EMPTY_DRIVER: DriverForm = {
  name: "", phone: "", email: "", licenseNumber: "", type: "Company Driver", hireDate: "", truckId: "", trailerId: "",
  driverPayPercent: String(companyCutToDriverPay(DEFAULT_COMPANY_KEEP["Company Driver"])), weeklyCarCapacity: "", fuelChargebackDefault: false,
};

function DriverStep({ onCreated }: { onCreated: (driver: { id: string; name: string }) => void }) {
  const [form, setForm] = React.useState<DriverForm>(EMPTY_DRIVER);
  const [error, setError] = React.useState<string | null>(null);
  const base = React.useId();
  const id = (k: string) => `${base}-${k}`;
  const patch = (p: Partial<DriverForm>) => setForm((f) => ({ ...f, ...p }));
  const create = useCreateDriver({ onSuccess: (driver) => onCreated({ id: driver.id, name: driver.name }), onError: (e) => setError(e.message) });
  // #84: the driver-pay % is a string until parseMarginPercent accepts it; a typo blocks the write.
  const pay = parseMarginPercent(form.driverPayPercent);
  const margin = pay === null ? null : driverPayToCompanyCut(pay);
  const submit = () => {
    setError(null);
    if (!form.name.trim()) { setError("The driver needs a name."); return; }
    if (margin === null) { setError("Driver pay must be a percent between 0 and 100."); return; }
    create.mutate({
      name: form.name.trim(), phone: form.phone, email: form.email.trim() || null, licenseNumber: form.licenseNumber.trim() || null,
      type: form.type, hireDate: form.hireDate || null, truckId: form.truckId || null, trailerId: form.trailerId || null,
      marginPercent: margin, weeklyCarCapacity: form.weeklyCarCapacity, fuelChargebackDefault: form.fuelChargebackDefault,
    });
  };
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <Field id={id("name")} label="Name"><Input id={id("name")} value={form.name} onChange={(e) => patch({ name: e.target.value })} placeholder="Full name" autoFocus /></Field>
        <Field id={id("type")} label="Type">
          <Select value={form.type} onValueChange={(type) => patch({ type, driverPayPercent: String(companyCutToDriverPay(defaultCompanyKeep(type))) })}>
            <SelectTrigger id={id("type")} className="w-full h-9" aria-label="Driver type"><SelectValue /></SelectTrigger>
            <SelectContent>{DRIVER_TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <Field id={id("phone")} label="Phone"><Input id={id("phone")} value={form.phone} onChange={(e) => patch({ phone: e.target.value })} /></Field>
        <Field id={id("email")} label="Email"><Input id={id("email")} type="email" value={form.email} onChange={(e) => patch({ email: e.target.value })} /></Field>
        <Field id={id("license")} label="CDL number"><Input id={id("license")} value={form.licenseNumber} onChange={(e) => patch({ licenseNumber: e.target.value })} /></Field>
        <Field id={id("hired")} label="Hire date"><KitDatePicker id={id("hired")} ariaLabel="Hire date" value={form.hireDate || undefined} onChange={(v) => patch({ hireDate: v ?? "" })} /></Field>
        <Field id={id("pay")} label="Driver pay % (driver keeps)"><Input id={id("pay")} type="number" inputMode="decimal" aria-invalid={margin === null || undefined} value={form.driverPayPercent} onChange={(e) => patch({ driverPayPercent: e.target.value })} /></Field>
        <Field id={id("cars")} label="Target cars / week"><Input id={id("cars")} type="number" min={0} value={form.weeklyCarCapacity} onChange={(e) => patch({ weeklyCarCapacity: e.target.value })} /></Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <FleetSelector kind="truck" label="Assigned truck" selectedId={form.truckId || null} selectedUnitNumber={null} onAssign={(truckId) => patch({ truckId })} />
        <FleetSelector kind="trailer" label="Assigned trailer" selectedId={form.trailerId || null} selectedUnitNumber={null} onAssign={(trailerId) => patch({ trailerId })} />
      </div>
      <Checkbox id={id("cb")} checked={form.fuelChargebackDefault} onCheckedChange={(c) => patch({ fuelChargebackDefault: c === true })} className="text-sm">
        Fuel bought on this driver&apos;s card is charged back on settlements by default
      </Checkbox>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex justify-end"><Button onClick={submit} disabled={create.isPending}>Create driver &amp; continue</Button></div>
    </div>
  );
}

interface Outcome { policySaved: boolean; deductions: number; documents: number; documentFailures: number }

export function DriverOnboardingWizard({ open, onClose, onFinished }: { open: boolean; onClose: () => void; onFinished: (driverId: string) => void }) {
  const [step, setStep] = React.useState(0);
  const [driver, setDriver] = React.useState<{ id: string; name: string } | null>(null);
  const [outcome, setOutcome] = React.useState<Outcome>({ policySaved: false, deductions: 0, documents: 0, documentFailures: 0 });
  const next = () => setStep((s) => Math.min(s + 1, ONBOARDING_STEPS.length - 1));
  // Closing after the roster row exists is "finish early": the profile shows what is still missing.
  const close = () => (driver ? onFinished(driver.id) : onClose());
  return (
    <Modal title="Onboard a driver" open={open} onCancel={close} footer={null} width={760} destroyOnHidden keyboard={false} maskClosable={false}
      wrapProps={{ onKeyDown: (e: React.KeyboardEvent) => { if (e.key !== "Escape") return; e.stopPropagation(); close(); } }}>
      <div className="space-y-4">
        <Steps size="small" current={step} items={ONBOARDING_STEPS.map((s) => ({ title: s.title }))} />
        {driver ? <p className="text-xs text-muted-foreground">Setting up <span className="font-medium text-foreground">{driver.name}</span>. Each step saves on its own; skip anything you do not have yet.</p> : null}
        {step === 0 ? <DriverStep onCreated={(d) => { setDriver(d); next(); }} /> : null}
        {step === 1 && driver ? <PayPolicyStep driverId={driver.id} onDone={(saved) => { setOutcome((o) => ({ ...o, policySaved: saved })); next(); }} /> : null}
        {step === 2 && driver ? <DeductionsStep driverId={driver.id} onDone={(count) => { setOutcome((o) => ({ ...o, deductions: count })); next(); }} /> : null}
        {step === 3 && driver ? <DqFileStep driverId={driver.id} onDone={(r) => { setOutcome((o) => ({ ...o, documents: r.documents, documentFailures: r.failures })); next(); }} /> : null}
        {step === 4 && driver ? (
          <div className="space-y-3">
            <ul className="list-disc space-y-1 pl-5 text-sm">{onboardingSummaryLines({ driverName: driver.name, ...outcome }).map((line) => <li key={line}>{line}</li>)}</ul>
            <div className="flex justify-end"><Button onClick={() => onFinished(driver.id)}>Open the driver profile</Button></div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
