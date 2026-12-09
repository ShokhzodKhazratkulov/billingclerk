"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "@/components/kit/toast";
import { Buildings, UploadSimple, Trash } from "@/components/kit/icons";
import { Card } from "@/components/kit/card";
import { Input } from "@/components/kit/input";
import { Textarea } from "@/components/kit/textarea";
import { Button } from "@/components/kit/button";
import { Field, FieldControl, FieldLabel } from "@/components/kit/field";
import { useOrg, useUpdateOrg, useUploadLogo, type OrgUpdate } from "@/lib/hooks/use-org";
import { SettlementPolicyCard } from "@/components/settings/settlement-policy-card";

// Cache-buster: /api/org/logo 302s to a presigned URL; append the logoKey so the
// <img> refetches after an upload changes the key (same URL otherwise caches).
function logoSrc(logoKey: string | null): string | null {
  return logoKey ? `/api/org/logo?v=${encodeURIComponent(logoKey)}` : null;
}

/** Empty string → null, so a cleared field saves NULL not "". */
function orNull(v: string): string | null {
  const t = v.trim();
  return t === "" ? null : t;
}

/**
 * Company profile / branding (Phase 7 #4) — the settings surface for the org
 * identity that prints on invoices: name, logo, USDOT/MC, address, phone, and
 * the remit-to block. owner/admin only (the tab gates it); the PATCH re-checks
 * server-side. Plain controlled form (matching the other settings sections),
 * client-validated to mirror the zod schema, dirty-tracked so Save only fires
 * on a real change.
 */
export const CompanySection = () => {
  const { data: org, isLoading } = useOrg();
  const update = useUpdateOrg();
  const uploadLogo = useUploadLogo();
  const fileRef = useRef<HTMLInputElement>(null);

  const [form, setForm] = useState({
    name: "",
    usDot: "",
    mcNumber: "",
    address: "",
    phone: "",
    remitTo: "",
  });
  const [nameError, setNameError] = useState<string | null>(null);

  // Hydrate the text fields ONCE per org (keyed on id), not on every `org`
  // change. A logo upload/remove mutates the org row → the cache re-seeds → a
  // naive `[org]` effect would re-run and wipe whatever the user is mid-typing
  // in the name/address fields. Guarding on id means the form fills on first
  // load and never clobbers unsaved text edits when only the logo changes.
  const hydratedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!org || hydratedFor.current === org.id) return;
    hydratedFor.current = org.id;
    setForm({
      name: org.name ?? "",
      usDot: org.usDot ?? "",
      mcNumber: org.mcNumber ?? "",
      address: org.address ?? "",
      phone: org.phone ?? "",
      remitTo: org.remitTo ?? "",
    });
  }, [org]);

  const set = (key: keyof typeof form) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  const dirty =
    !!org &&
    (form.name !== (org.name ?? "") ||
      form.usDot !== (org.usDot ?? "") ||
      form.mcNumber !== (org.mcNumber ?? "") ||
      form.address !== (org.address ?? "") ||
      form.phone !== (org.phone ?? "") ||
      form.remitTo !== (org.remitTo ?? ""));

  const handleSave = async () => {
    if (form.name.trim() === "") {
      setNameError("Company name is required.");
      return;
    }
    setNameError(null);
    const patch: OrgUpdate = {
      name: form.name.trim(),
      usDot: orNull(form.usDot),
      mcNumber: orNull(form.mcNumber),
      address: orNull(form.address),
      phone: orNull(form.phone),
      remitTo: orNull(form.remitTo),
    };
    try {
      await update.mutateAsync(patch);
      toast.success("Company profile saved.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to save.");
    }
  };

  const handleLogoPick = async (file: File | null) => {
    if (!file) return;
    try {
      // The upload route stores the file AND persists logoKey server-side (the
      // client never names a key — IDOR risk), then the hook refreshes the org.
      await uploadLogo.mutateAsync(file);
      toast.success("Logo updated.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Logo upload failed.");
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const handleLogoRemove = async () => {
    try {
      // removeLogo flag, not a client-supplied key — PATCH can only CLEAR.
      await update.mutateAsync({ removeLogo: true });
      toast.success("Logo removed.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to remove logo.");
    }
  };

  const src = logoSrc(org?.logoKey ?? null);
  const busy = update.isPending || uploadLogo.isPending;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-foreground">Company Profile</h2>
        <p className="text-xs text-muted-foreground mt-1">
          Your company identity — shown on invoices and settlement statements.
        </p>
      </div>

      <Card className="gap-6 p-6 sm:p-8">
        {/* Logo */}
        <div className="flex items-center gap-5">
          <div className="w-20 h-20 rounded-xl bg-muted border flex items-center justify-center overflow-hidden shrink-0">
            {src ? (
              // A presigned 302 redirect from our own route — next/image can't
              // proxy it, so a plain img is correct here.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={src} alt="Company logo" className="w-full h-full object-contain" />
            ) : (
              <Buildings className="w-8 h-8 text-muted-foreground" weight="light" />
            )}
          </div>
          <div className="flex flex-col gap-2">
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => handleLogoPick(e.target.files?.[0] ?? null)}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => fileRef.current?.click()}
                isLoading={uploadLogo.isPending}
                disabled={isLoading}
              >
                <UploadSimple weight="bold" />
                {org?.logoKey ? "Replace logo" : "Upload logo"}
              </Button>
              {org?.logoKey && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleLogoRemove}
                  disabled={busy}
                  className="text-muted-foreground hover:text-danger"
                >
                  <Trash weight="bold" />
                  Remove
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">PNG, JPEG, or WebP. Max 2MB.</p>
          </div>
        </div>

        {/* Identity fields */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field className="sm:col-span-2" error={nameError}>
            <FieldLabel>Company name</FieldLabel>
            <FieldControl>
              <Input
                value={form.name}
                onChange={(e) => set("name")(e.target.value)}
                placeholder="Acme Auto Transport LLC"
                maxLength={200}
              />
            </FieldControl>
          </Field>

          <Field>
            <FieldLabel>USDOT number</FieldLabel>
            <FieldControl>
              <Input
                value={form.usDot}
                onChange={(e) => set("usDot")(e.target.value)}
                placeholder="1234567"
                maxLength={40}
              />
            </FieldControl>
          </Field>

          <Field>
            <FieldLabel>MC number</FieldLabel>
            <FieldControl>
              <Input
                value={form.mcNumber}
                onChange={(e) => set("mcNumber")(e.target.value)}
                placeholder="MC-987654"
                maxLength={40}
              />
            </FieldControl>
          </Field>

          <Field>
            <FieldLabel>Phone</FieldLabel>
            <FieldControl>
              <Input
                value={form.phone}
                onChange={(e) => set("phone")(e.target.value)}
                placeholder="(555) 123-4567"
                maxLength={40}
              />
            </FieldControl>
          </Field>

          <Field>
            <FieldLabel>Address</FieldLabel>
            <FieldControl>
              <Input
                value={form.address}
                onChange={(e) => set("address")(e.target.value)}
                placeholder="123 Fleet St, Dallas, TX 75001"
                maxLength={300}
              />
            </FieldControl>
          </Field>

          <Field
            className="sm:col-span-2"
            description="Printed on invoices under “Remit payment to”. Include payee name and mailing address or bank details."
          >
            <FieldLabel>Remit-to instructions</FieldLabel>
            <FieldControl>
              <Textarea
                value={form.remitTo}
                onChange={(e) => set("remitTo")(e.target.value)}
                placeholder={"Make checks payable to Acme Auto Transport LLC\n123 Fleet St, Dallas, TX 75001"}
                rows={3}
                maxLength={1000}
              />
            </FieldControl>
          </Field>
        </div>

        <div className="flex justify-end">
          <Button onClick={handleSave} isLoading={update.isPending} disabled={!dirty || isLoading}>
            Save changes
          </Button>
        </div>
      </Card>
      <SettlementPolicyCard />
    </div>
  );
};
