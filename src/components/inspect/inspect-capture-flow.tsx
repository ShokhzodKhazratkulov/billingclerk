"use client";

/**
 * eBOL public capture flow (Phase 1b) — the driver-facing, token-authenticated
 * mobile form for one inspection phase. C-8: ZERO server imports anywhere in
 * this tree — only inspection-shared / inspection-terms / request-json /
 * react-query / ui primitives.
 *
 * Save-as-you-go: field edits are merged into a pending patch and flushed as a
 * debounced POST /api/inspect/save (blur commits text; chips/steppers commit
 * on tap). Photos and damage entries are immediate rows through their own
 * routes (owned here so the sign step can gate on photo count). A 409
 * "already signed" from ANY write means the phase got signed under us —
 * bubble up to a state refetch and the page flips to the done screen (the
 * server transition table is the guard, C-2; this UI only mirrors it).
 */
import * as React from "react";
import { Check } from "@phosphor-icons/react";
import { requestJson } from "@/lib/hooks/request-json";
import {
  INSPECTION_CONDITIONS,
  INSPECTION_CONDITION_LABELS,
  type InspectionCondition,
  type InspectStateActiveVM,
} from "@/lib/inspection-shared";
import { BOL_TERMS, BOL_TERMS_PREAMBLE, SECTION_C_TEXT, EBOL_CONSENT_TEXT } from "@/lib/inspection-terms";
import { Input, Textarea } from "@/components/tma/tma-form-controls";
import { PhotoSection, type InspectPhoto } from "./photo-section";
import { DamageSection, type InspectDamage } from "./damage-section";
import { FrameDamageSection } from "./frame-damage-section";
import { SignStep } from "./sign-step";

const ODOMETER_MAX = 2_000_000;

type SaveStatus = "idle" | "saving" | "saved" | "error";

export function InspectCaptureFlow({
  token,
  vm,
  onRefetch,
}: {
  token: string;
  vm: InspectStateActiveVM;
  onRefetch: () => void;
}) {
  const isPickup = vm.phase === "Pickup";

  // Captured-so-far state — initialized ONCE from the VM (local edits are the
  // truth while this stays mounted; a focus-refetch must not clobber typing).
  const [photos, setPhotos] = React.useState<InspectPhoto[]>(vm.photos);
  const [damages, setDamages] = React.useState<InspectDamage[]>(vm.damages);
  const [odometer, setOdometer] = React.useState(
    vm.fields.odometer != null ? String(vm.fields.odometer) : ""
  );
  const [conditions, setConditions] = React.useState<InspectionCondition[]>(vm.fields.conditions);
  const [comments, setComments] = React.useState(vm.fields.comments ?? "");
  const [partyName, setPartyName] = React.useState(vm.fields.partyName ?? "");
  const [partyPhone, setPartyPhone] = React.useState(vm.fields.partyPhone ?? "");
  const [keysCount, setKeysCount] = React.useState(vm.fields.keysCount ?? 0);
  const [remotesCount, setRemotesCount] = React.useState(vm.fields.remotesCount ?? 0);
  const [headrestsCount, setHeadrestsCount] = React.useState(vm.fields.headrestsCount ?? 0);

  // Photo uploads still in flight — the sign step blocks submit while >0 (F10).
  const [uploadsInFlight, setUploadsInFlight] = React.useState(0);

  // Geolocation once on mount, graceful denial (photos stamp + sign coords).
  const [coords, setCoords] = React.useState<{ lat: number; lng: number } | null>(null);
  React.useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => {}, // denied / unavailable → stamp and sign simply omit GPS
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 }
    );
  }, []);

  // ── Debounced merge-and-flush save queue ─────────────────────────────────
  const [saveStatus, setSaveStatus] = React.useState<SaveStatus>("idle");
  const pendingRef = React.useRef<Record<string, unknown>>({});
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  // Serialize flushes so a retry can't race a fresh flush and double-send /
  // reorder patches (a save is a whole-payload POST).
  const inFlightRef = React.useRef(false);
  // Last odometer value the server actually accepted — garbage reverts to THIS,
  // not the stale mount-time snapshot (F13a). Updated on each successful save.
  const lastSavedOdometerRef = React.useRef<number | null>(vm.fields.odometer ?? null);
  // Latest-callback ref, synced in an effect (React Compiler forbids
  // render-time ref writes) — the debounced flush closure must call the
  // CURRENT refetch, not the one captured when the timer was armed.
  const onRefetchRef = React.useRef(onRefetch);
  React.useEffect(() => {
    onRefetchRef.current = onRefetch;
  });

  /** Flush the pending patch. Returns true on success (or nothing-to-send),
   *  false when the patch could not be saved and was re-queued for retry. On
   *  failure the failed keys are merged BACK UNDER any newer edits so no edit
   *  is ever discarded (F1), and a single delayed retry is scheduled. */
  const flush = React.useCallback(async (): Promise<boolean> => {
    if (inFlightRef.current) return false;
    const payload = pendingRef.current;
    if (Object.keys(payload).length === 0) return true;
    pendingRef.current = {};
    inFlightRef.current = true;
    setSaveStatus("saving");
    try {
      await requestJson<{ ok: true }>("/api/inspect/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, ...payload }),
      });
      // Record the odometer value the server accepted (F13a).
      if ("odometer" in payload) {
        const v = payload.odometer;
        lastSavedOdometerRef.current = typeof v === "number" ? v : null;
      }
      setSaveStatus("saved");
      if (flashRef.current) clearTimeout(flashRef.current);
      flashRef.current = setTimeout(() => setSaveStatus("idle"), 2000);
      return true;
    } catch (e) {
      const message = e instanceof Error ? e.message : "";
      if (message.includes("already been signed")) {
        onRefetchRef.current();
        return false;
      }
      // Re-queue the failed patch UNDER any edits that arrived while it was in
      // flight (newer values win), so the pending payload is never lost.
      pendingRef.current = { ...payload, ...pendingRef.current };
      setSaveStatus("error");
      // Single delayed retry (a later edit's debounce also re-flushes).
      if (retryRef.current) clearTimeout(retryRef.current);
      retryRef.current = setTimeout(() => void flush(), 3000);
      return false;
    } finally {
      inFlightRef.current = false;
    }
  }, [token]);

  const queueSave = React.useCallback(
    (patch: Record<string, unknown>) => {
      Object.assign(pendingRef.current, patch);
      setSaveStatus("saving");
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => void flush(), 600);
    },
    [flush]
  );

  /** Imperative flush for the sign step: cancel the debounce, send whatever is
   *  pending NOW, and report whether the save landed. Sign must not build the
   *  multipart until the last field edit is persisted (F1). */
  const flushNow = React.useCallback(async (): Promise<boolean> => {
    if (timerRef.current) clearTimeout(timerRef.current);
    // If a flush is already running, wait for it to settle, then flush again to
    // catch anything queued in the meantime.
    while (inFlightRef.current) await new Promise((r) => setTimeout(r, 50));
    return flush();
  }, [flush]);

  React.useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (flashRef.current) clearTimeout(flashRef.current);
      if (retryRef.current) clearTimeout(retryRef.current);
    },
    []
  );

  const commitOdometer = () => {
    const trimmed = odometer.trim();
    if (trimmed === "") {
      queueSave({ odometer: null });
      return;
    }
    const n = Number(trimmed);
    // C-5 spirit: garbage never coerces to 0 — revert to the LAST SUCCESSFULLY
    // SAVED value (F13a), not the stale mount-time snapshot.
    if (!Number.isInteger(n) || n < 0 || n > ODOMETER_MAX) {
      const saved = lastSavedOdometerRef.current;
      setOdometer(saved != null ? String(saved) : "");
      return;
    }
    queueSave({ odometer: n });
  };

  const toggleCondition = (c: InspectionCondition) => {
    const next = conditions.includes(c)
      ? conditions.filter((x) => x !== c)
      : [...conditions, c];
    setConditions(next);
    queueSave({ conditions: next });
  };

  const commentsKey = isPickup ? "comments" : "exception";
  const commentsLabel = isPickup ? "Driver comments" : "Exception by consignee";
  const partyLabel = isPickup ? "Consignor" : "Consignee";
  const otherPhase = isPickup ? "Delivery" : "Pickup";

  const saveIndicator =
    saveStatus === "saving"
      ? "Saving…"
      : saveStatus === "saved"
        ? "Saved ✓"
        : saveStatus === "error"
          ? "Not saved — retrying"
          : "";

  return (
    <div className="mx-auto min-h-screen w-full max-w-lg pb-16">
      {/* Sticky load header — what the driver is standing in front of. */}
      <header className="tma-inspection-header sticky top-0 z-10 border-b border-border bg-background/95 px-4 py-3 backdrop-blur">
        <p className="text-xs text-muted-foreground">{vm.orgName}</p>
        <h1 className="text-base font-bold text-foreground">{vm.phase} Inspection</h1>
        <p className="text-xs text-muted-foreground">
          {vm.load.loadNumber ? `Load ${vm.load.loadNumber}` : "Load"}
          {vm.load.vehicleInfo ? ` · ${vm.load.vehicleInfo}` : ""}
          {vm.load.vehicleColor ? ` · ${vm.load.vehicleColor}` : ""}
        </p>
        {vm.load.vin && <p className="font-mono text-xs text-muted-foreground">VIN {vm.load.vin}</p>}
        {vm.load.stopAddress && <p className="text-xs text-muted-foreground">{vm.load.stopAddress}</p>}
      </header>

      <div className="space-y-6 px-4 pt-4">
        {vm.otherPhaseSigned && (
          <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            {otherPhase} inspection already completed for this load.
          </p>
        )}

        <PhotoSection
          token={token}
          phase={vm.phase}
          loadNumber={vm.load.loadNumber}
          coords={coords}
          photos={photos}
          onPhotosChange={setPhotos}
          photoCap={vm.photoCap}
          signed={false}
          onPhaseSigned={onRefetch}
          onPendingChange={setUploadsInFlight}
        />

        {/* ── Fields (save-on-blur / on-tap) ─────────────────────────────── */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-foreground">Details</h2>
            <span
              aria-live="polite"
              className={
                saveStatus === "error"
                  ? "text-xs font-medium text-warning"
                  : "text-xs text-muted-foreground"
              }
            >
              {saveIndicator}
            </span>
          </div>

          <label className="flex flex-col gap-1" htmlFor="inspect-odometer">
            <span className="text-xs font-medium text-muted-foreground">Odometer</span>
            <Input
              id="inspect-odometer"
              uiSize="lg"
              inputMode="numeric"
              className="tma-tabular"
              value={odometer}
              onChange={(e) => setOdometer(e.target.value)}
              onBlur={commitOdometer}
              placeholder="e.g. 84213"
            />
          </label>

          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">Conditions</span>
            <div className="flex flex-wrap gap-2">
              {INSPECTION_CONDITIONS.map((c) => {
                const active = conditions.includes(c);
                return (
                  <button
                    key={c}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleCondition(c)}
                    className={
                      active
                        ? "inline-flex h-11 items-center gap-2 rounded-full border border-border-strong bg-muted px-4 text-sm font-medium text-foreground"
                        : "inline-flex h-11 items-center gap-2 rounded-full border border-input bg-transparent px-4 text-sm font-medium text-foreground hover:border-border-strong hover:bg-muted"
                    }
                  >
                    {active && <Check className="size-4" weight="bold" aria-hidden="true" />}
                    {INSPECTION_CONDITION_LABELS[c]}
                  </button>
                );
              })}
            </div>
          </div>

          <label className="flex flex-col gap-1" htmlFor="inspect-comments">
            <span className="text-xs font-medium text-muted-foreground">{commentsLabel}</span>
            <Textarea
              id="inspect-comments"
              value={comments}
              onChange={(e) => setComments(e.target.value)}
              onBlur={() => queueSave({ [commentsKey]: comments.trim() || null })}
              maxLength={2000}
              rows={3}
            />
          </label>

          <label className="flex flex-col gap-1" htmlFor="inspect-party-name">
            <span className="text-xs font-medium text-muted-foreground">{partyLabel} name</span>
            <Input
              id="inspect-party-name"
              uiSize="lg"
              value={partyName}
              onChange={(e) => setPartyName(e.target.value)}
              onBlur={() => queueSave({ partyName: partyName.trim() || null })}
              maxLength={120}
              autoComplete="name"
            />
          </label>

          <label className="flex flex-col gap-1" htmlFor="inspect-party-phone">
            <span className="text-xs font-medium text-muted-foreground">{partyLabel} phone</span>
            <Input
              id="inspect-party-phone"
              uiSize="lg"
              type="tel"
              value={partyPhone}
              onChange={(e) => setPartyPhone(e.target.value)}
              onBlur={() => queueSave({ partyPhone: partyPhone.trim() || null })}
              maxLength={40}
              autoComplete="tel"
            />
          </label>

          {!isPickup && (
            <div className="space-y-2">
              <Stepper
                label="Keys"
                value={keysCount}
                onChange={(n) => {
                  setKeysCount(n);
                  queueSave({ keysCount: n });
                }}
              />
              <Stepper
                label="Remotes"
                value={remotesCount}
                onChange={(n) => {
                  setRemotesCount(n);
                  queueSave({ remotesCount: n });
                }}
              />
              <Stepper
                label="Headrests"
                value={headrestsCount}
                onChange={(n) => {
                  setHeadrestsCount(n);
                  queueSave({ headrestsCount: n });
                }}
              />
            </div>
          )}
        </section>

        <FrameDamageSection
          token={token}
          phase={vm.phase}
          damages={damages}
          vehicleType={vm.load.vehicleType}
          onChanged={onRefetch}
        />

        <DamageSection
          token={token}
          damages={damages}
          onDamagesChange={setDamages}
          signed={false}
          onPhaseSigned={onRefetch}
        />

        {/* ── Legal: Section C + full T&C above the sign step ────────────── */}
        <section className="space-y-3">
          <p className="tma-type-body text-muted-foreground">{SECTION_C_TEXT}</p>
          <details className="rounded-md border px-3 py-2">
            <summary className="flex min-h-[var(--tma-touch-target-min,2.75rem)] cursor-pointer items-center text-sm font-medium text-foreground">
              Terms &amp; Conditions
            </summary>
            <div className="tma-type-body mt-2 space-y-2 text-muted-foreground">
              <p>{BOL_TERMS_PREAMBLE}</p>
              <ol className="list-decimal space-y-1 pl-4">
                {BOL_TERMS.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ol>
              <p>{EBOL_CONSENT_TEXT}</p>
            </div>
          </details>
        </section>

        <SignStep
          token={token}
          phase={vm.phase}
          driverName={vm.load.driverName}
          initialName={vm.fields.partyName}
          photoAngles={photos.map((photo) => photo.angle)}
          uploadsInFlight={uploadsInFlight}
          coords={coords}
          flushNow={flushNow}
          onSigned={onRefetch}
        />
      </div>
    </div>
  );
}

/** – n + counter, 0..99, 44px touch targets (delivery keys/remotes/headrests). */
function Stepper({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
}) {
  return (
    <div className="flex items-center justify-between rounded-md border border-input px-3 py-1.5">
      <span className="text-sm font-medium text-foreground">{label}</span>
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label={`Decrease ${label}`}
          disabled={value <= 0}
          onClick={() => onChange(Math.max(0, value - 1))}
          className="flex size-11 items-center justify-center rounded-md text-lg font-semibold text-foreground disabled:opacity-40"
        >
          –
        </button>
        <span className="w-8 text-center text-sm font-semibold tabular-nums">{value}</span>
        <button
          type="button"
          aria-label={`Increase ${label}`}
          disabled={value >= 99}
          onClick={() => onChange(Math.min(99, value + 1))}
          className="flex size-11 items-center justify-center rounded-md text-lg font-semibold text-foreground disabled:opacity-40"
        >
          +
        </button>
      </div>
    </div>
  );
}
