"use client";

import { useRef, useState } from "react";
import { Buildings, UploadSimple } from "@/components/kit/icons";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Checkbox } from "@/components/kit/checkbox";
import { Field, FieldControl, FieldLabel } from "@/components/kit/field";
import { Input } from "@/components/kit/input";
import { Textarea } from "@/components/kit/textarea";
import { toast } from "@/components/kit/toast";
import {
  useCreateFactor,
  useFactors,
  useUpdateFactor,
  useUploadFactorStamp,
} from "@/lib/hooks/use-factors";

const emptyForm = {
  name: "",
  contactEmail: "",
  contactPhone: "",
  remitToAddress: "",
  advanceRatePercent: "",
  feePercent: "",
  recourse: true,
  contractExpiresOn: "",
};

function orNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function percentOrNull(value: string, label: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    throw new Error(`${label} must be between 0 and 100.`);
  }
  return parsed;
}

export function FactorManagementSection() {
  const query = useFactors(true);
  const create = useCreateFactor();
  const update = useUpdateFactor();
  const upload = useUploadFactorStamp();
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploadFactorId, setUploadFactorId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);

  const set = (key: keyof typeof form) => (value: string | boolean) =>
    setForm((current) => ({ ...current, [key]: value }));

  const createOne = async () => {
    setFormError(null);
    try {
      await create.mutateAsync({
        name: form.name.trim(),
        contactEmail: orNull(form.contactEmail),
        contactPhone: orNull(form.contactPhone),
        remitToAddress: orNull(form.remitToAddress),
        advanceRatePercent: percentOrNull(form.advanceRatePercent, "Advance rate"),
        feePercent: percentOrNull(form.feePercent, "Fee rate"),
        recourse: form.recourse,
        contractExpiresOn: orNull(form.contractExpiresOn),
      });
      setForm(emptyForm);
      toast.success("Factor created.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Factor creation failed.";
      setFormError(message);
      toast.error(message);
    }
  };

  const chooseStamp = (factorId: string) => {
    setUploadFactorId(factorId);
    fileRef.current?.click();
  };

  const uploadStamp = async (file: File | null) => {
    const factorId = uploadFactorId;
    if (!file || !factorId) return;
    try {
      await upload.mutateAsync({ factorId, file });
      toast.success("NOA stamp updated.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "NOA stamp upload failed.");
    } finally {
      setUploadFactorId(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const toggleArchive = async (id: string, archived: boolean) => {
    try {
      await update.mutateAsync({ id, archived });
      toast.success(archived ? "Factor archived." : "Factor restored.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Factor update failed.");
    }
  };

  const busy = create.isPending || update.isPending || upload.isPending;
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-bold text-foreground">Invoice factoring</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Maintain factor remit-to details and an optional NOA stamp. Assign factors from a load&apos;s Billing section.
        </p>
      </div>

      <Card className="gap-4 p-6">
        <div className="flex items-start gap-3">
          <Buildings className="mt-0.5 h-5 w-5 text-muted-foreground" weight="bold" />
          <div>
            <div className="font-semibold text-foreground">Add factor</div>
            <p className="text-xs text-muted-foreground">
              Contract rates are reference percentages only. Assignment never records an advance, fee, reserve, or submission.
            </p>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field error={formError && !form.name.trim() ? "Factor name is required." : undefined}>
            <FieldLabel>Factor name</FieldLabel>
            <FieldControl>
              <Input value={form.name} maxLength={200} onChange={(event) => set("name")(event.target.value)} />
            </FieldControl>
          </Field>
          <Field>
            <FieldLabel>Contact email</FieldLabel>
            <FieldControl>
              <Input type="email" value={form.contactEmail} maxLength={320} onChange={(event) => set("contactEmail")(event.target.value)} />
            </FieldControl>
          </Field>
          <Field>
            <FieldLabel>Contact phone</FieldLabel>
            <FieldControl>
              <Input value={form.contactPhone} maxLength={80} onChange={(event) => set("contactPhone")(event.target.value)} />
            </FieldControl>
          </Field>
          <Field>
            <FieldLabel>Contract expiration</FieldLabel>
            <FieldControl>
              <Input type="date" value={form.contractExpiresOn} onChange={(event) => set("contractExpiresOn")(event.target.value)} />
            </FieldControl>
          </Field>
          <Field>
            <FieldLabel>Advance rate (%)</FieldLabel>
            <FieldControl>
              <Input type="number" min="0" max="100" step="0.01" value={form.advanceRatePercent} onChange={(event) => set("advanceRatePercent")(event.target.value)} />
            </FieldControl>
          </Field>
          <Field>
            <FieldLabel>Fee rate (%)</FieldLabel>
            <FieldControl>
              <Input type="number" min="0" max="100" step="0.01" value={form.feePercent} onChange={(event) => set("feePercent")(event.target.value)} />
            </FieldControl>
          </Field>
          <Field className="sm:col-span-2">
            <FieldLabel>Factor remit-to address</FieldLabel>
            <FieldControl>
              <Textarea rows={3} maxLength={2000} value={form.remitToAddress} onChange={(event) => set("remitToAddress")(event.target.value)} />
            </FieldControl>
          </Field>
          <Checkbox
            checked={form.recourse}
            onCheckedChange={(checked) => set("recourse")(checked === true)}
          >
            Recourse contract
          </Checkbox>
          <div className="flex items-center justify-end">
            <Button disabled={busy || !form.name.trim()} isLoading={create.isPending} onClick={() => void createOne()}>
              Add factor
            </Button>
          </div>
        </div>
        {formError && form.name.trim() ? <p role="alert" className="text-sm text-danger">{formError}</p> : null}
      </Card>

      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg"
        className="hidden"
        onChange={(event) => void uploadStamp(event.target.files?.[0] ?? null)}
      />
      <div className="grid gap-3">
        {(query.data ?? []).map((factor) => (
          <Card key={factor.id} className="gap-3 p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="font-semibold text-foreground">
                  {factor.name}{factor.archivedAt ? " · Archived" : ""}
                </div>
                <div className="mt-1 whitespace-pre-line text-xs text-muted-foreground">
                  {factor.remitToAddress ?? "No remit-to address"}
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {factor.hasNoaStamp ? "NOA stamp attached" : "Text NOA only"} · {factor.assignedInvoiceCount} assigned invoice{factor.assignedInvoiceCount === 1 ? "" : "s"}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {!factor.archivedAt ? (
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => chooseStamp(factor.id)}>
                    <UploadSimple weight="bold" />
                    {factor.hasNoaStamp ? "Replace stamp" : "Upload stamp"}
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void toggleArchive(factor.id, !factor.archivedAt)}
                >
                  {factor.archivedAt ? "Restore" : "Archive"}
                </Button>
              </div>
            </div>
          </Card>
        ))}
        {!query.isLoading && !query.error && (query.data?.length ?? 0) === 0 ? (
          <p className="text-sm text-muted-foreground">No factors configured.</p>
        ) : null}
        {query.error ? <p role="alert" className="text-sm text-danger">{query.error.message}</p> : null}
      </div>
    </div>
  );
}
