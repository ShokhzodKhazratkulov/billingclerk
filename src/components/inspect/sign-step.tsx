"use client";

/**
 * eBOL public capture — the sign step (C-8: zero server imports).
 *
 * Pickup collects TWO signatures (consignor + driver) plus the consignor's
 * typed name; Delivery collects the consignee's name + signature. Submit is
 * multipart to /api/inspect/sign with the pad PNGs and the coords granted on
 * mount. The enable gate mirrors every required photo angle, name, and pad;
 * the server re-enforces every requirement (C-2), so a 409/422 answer is
 * surfaced in the inline alert and an already-signed race bubbles up to a
 * state refetch.
 */
import * as React from "react";
import { requestJson } from "@/lib/hooks/request-json";
import {
  ORIGIN_AGREEMENT_TEXT,
  DELIVERY_RELEASE_TEXT,
  EBOL_CONSENT_TEXT,
} from "@/lib/inspection-terms";
import {
  missingRequiredPhotoAngles,
  PHOTO_ANGLE_LABELS,
  type InspectionPhase,
} from "@/lib/inspection-shared";
import { SignaturePad, type SignaturePadHandle } from "@/components/kit/signature-pad";
import { Input } from "@/components/tma/tma-form-controls";
import { Button } from "@/components/tma/tma-button";
// Telegram haptics: a client-only, zero-server util that no-ops outside a
// Telegram WebView (and version-gates itself), so importing it here is safe
// even though this component also renders in a plain browser preview.
import { useTmaPlatform } from "@/lib/tma/platform/provider";

export function SignStep({
  token,
  phase,
  driverName,
  initialName,
  photoAngles,
  uploadsInFlight,
  coords,
  flushNow,
  onSigned,
}: {
  token: string;
  phase: InspectionPhase;
  driverName: string | null;
  /** Party name already saved via the fields section (pre-fill). */
  initialName: string | null;
  photoAngles: readonly (string | null)[];
  /** Photo uploads still in flight — submit is blocked while >0 (F10). */
  uploadsInFlight: number;
  coords: { lat: number; lng: number } | null;
  /** Force-persist any pending field save; returns false if it couldn't (F1). */
  flushNow: () => Promise<boolean>;
  onSigned: () => void;
}) {
  const platform = useTmaPlatform();
  const isPickup = phase === "Pickup";
  const [name, setName] = React.useState(initialName ?? "");
  const [partyEmpty, setPartyEmpty] = React.useState(true);
  const [driverEmpty, setDriverEmpty] = React.useState(true);
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const partyPadRef = React.useRef<SignaturePadHandle | null>(null);
  const driverPadRef = React.useRef<SignaturePadHandle | null>(null);

  const partyLabel = isPickup ? "Consignor" : "Consignee";
  const agreement = isPickup ? ORIGIN_AGREEMENT_TEXT : DELIVERY_RELEASE_TEXT;

  const missing: string[] = [];
  const missingAngles = missingRequiredPhotoAngles(photoAngles);
  if (missingAngles.length > 0) {
    missing.push(
      `photos: ${missingAngles.map((angle) => PHOTO_ANGLE_LABELS[angle]).join(", ")}`
    );
  }
  if (uploadsInFlight > 0) missing.push("photo uploads to finish");
  if (!name.trim()) missing.push(`${partyLabel.toLowerCase()} name`);
  if (partyEmpty) missing.push(`${partyLabel.toLowerCase()} signature`);
  if (isPickup && driverEmpty) missing.push("driver signature");
  const canSubmit = missing.length === 0 && !submitting;

  const submit = async () => {
    if (!canSubmit) return;
    const submittedName = name.trim();
    setSubmitting(true);
    setError(null);
    try {
      // Snapshot the complete consent payload before the first await can yield
      // to another interaction. The controls remain frozen until this
      // transaction succeeds or fails.
      const [partyBlob, driverBlob] = await Promise.all([
        partyPadRef.current?.getBlob() ?? Promise.resolve(null),
        isPickup
          ? driverPadRef.current?.getBlob() ?? Promise.resolve(null)
          : Promise.resolve(null),
      ]);
      if (!partyBlob) throw new Error(`${partyLabel} signature is required.`);
      if (isPickup && !driverBlob) {
        throw new Error("Driver signature is required.");
      }

      // Persist any pending field edit before the server builds the signed BOL.
      // A failed save blocks the sign.
      const saved = await flushNow();
      if (!saved) {
        throw new Error("Couldn't save your latest changes. Check your connection and try again.");
      }
      const fd = new FormData();
      fd.append("token", token);
      if (coords) {
        fd.append("lat", String(coords.lat));
        fd.append("lng", String(coords.lng));
      }
      if (isPickup) {
        fd.append("consignorName", submittedName);
        fd.append(
          "consignorSignature",
          new File([partyBlob], "consignor.png", { type: "image/png" })
        );
        fd.append(
          "driverSignature",
          new File([driverBlob!], "driver.png", { type: "image/png" })
        );
      } else {
        fd.append("consigneeName", submittedName);
        fd.append(
          "consigneeSignature",
          new File([partyBlob], "consignee.png", { type: "image/png" })
        );
      }
      await requestJson<{ ok: true; status: string }>("/api/inspect/sign", {
        method: "POST",
        body: fd,
      });
      platform.haptics.notify("success");
      onSigned();
    } catch (e) {
      const message = e instanceof Error ? e.message : "Something went wrong";
      if (message.includes("Already signed")) {
        // Signed under us (double-tap / second device) — the refetched state
        // renders the done screen; no error to show.
        onSigned();
      } else {
        platform.haptics.notify("error");
        setError(message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="space-y-4 border-t pt-5">
      <h2 className="text-sm font-semibold text-foreground">Sign &amp; complete</h2>

      <p className="tma-type-body text-muted-foreground">{agreement}</p>
      <p className="tma-type-body text-muted-foreground">{EBOL_CONSENT_TEXT}</p>

      <label className="flex flex-col gap-1" htmlFor="sign-party-name">
        <span className="text-xs font-medium text-muted-foreground">{partyLabel} name</span>
        <Input
          id="sign-party-name"
          uiSize="lg"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={`${partyLabel} full name`}
          maxLength={120}
          autoComplete="name"
          disabled={submitting}
        />
      </label>

      <div className="space-y-1">
        <span className="text-xs font-medium text-muted-foreground">{partyLabel} signature</span>
        <SignaturePad
          ref={partyPadRef}
          label={`${partyLabel} — sign here`}
          typedSignature={name}
          onEmptyChange={setPartyEmpty}
          disabled={submitting}
        />
      </div>

      {isPickup && (
        <div className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">
            Driver signature{driverName ? ` — ${driverName}` : ""}
          </span>
          <SignaturePad
            ref={driverPadRef}
            label="Driver — sign here"
            typedSignature={driverName ?? ""}
            onEmptyChange={setDriverEmpty}
            disabled={submitting}
          />
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-md border border-danger/30 bg-danger-bg px-3 py-2.5 text-sm text-danger"
        >
          {error}
        </div>
      )}

      {uploadsInFlight > 0 && !submitting && (
        <p className="text-xs text-muted-foreground">Waiting for photo uploads…</p>
      )}
      {!canSubmit && !submitting && uploadsInFlight === 0 && missing.length > 0 && (
        <p className="text-xs text-muted-foreground">Still needed: {missing.join(", ")}.</p>
      )}

      <Button
        type="button"
        className="h-11 w-full"
        disabled={!canSubmit}
        isLoading={submitting}
        onClick={submit}
      >
        {isPickup ? "Sign pickup inspection" : "Sign delivery inspection"}
      </Button>
    </section>
  );
}
