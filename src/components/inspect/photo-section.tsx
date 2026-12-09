"use client";

/**
 * eBOL public capture — photo section (C-8: zero server imports).
 *
 * Every picked file is re-encoded CLIENT-SIDE to JPEG via canvas (max edge
 * 1920, q0.8) with a burned-in bottom stamp bar (phase · load# · local time ·
 * GPS when granted) BEFORE upload — competitor parity: the stamp is part of
 * the evidence image, not metadata that can drift. Uploads go one at a time
 * (photos are multi-MB on cell connections; serial keeps memory + bandwidth
 * sane) with an optimistic spinner thumbnail per pending file.
 *
 * The photo list itself is owned by the parent flow (the sign step needs the
 * count); this section renders it and mutates through the public token routes.
 * Server enforces the cap + the phase-signed guard — a 409 here means the
 * phase got signed under us, so we bubble up for a state refetch (C-2: the
 * server is the guard, this is just the mirror).
 */
import * as React from "react";
import { Barcode, Camera, Check, X, CircleNotch, Gauge, Key } from "@phosphor-icons/react";
import { tmaToast as toast } from "@/components/tma/tma-toast";
import { requestJson } from "@/lib/hooks/request-json";
import { usePhotoStaging } from "@/lib/tma/platform/use-photo-staging";
import {
  EXTERIOR_ANGLES,
  PHOTO_ANGLES,
  PHOTO_ANGLE_LABELS,
  type InspectionPhase,
  type PhotoAngle,
} from "@/lib/inspection-shared";

export interface InspectPhoto {
  id: string;
  caption: string | null;
  angle: string | null;
}

const MAX_EDGE = 1920;
const JPEG_QUALITY = 0.8;

function loadImageEl(file: File): Promise<{ img: HTMLImageElement; revoke: () => void }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, revoke: () => URL.revokeObjectURL(url) });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Couldn't read that image."));
    };
    img.src = url;
  });
}

/** Re-encode to JPEG (max edge 1920, q0.8) and burn the stamp bar. */
async function reencodeWithStamp(
  file: File,
  stamp: string
): Promise<{ blob: Blob; caption: string }> {
  const { img, revoke } = await loadImageEl(file);
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Couldn't process that image.");
    ctx.drawImage(img, 0, 0, w, h);

    // Stamp bar: semi-transparent black strip, white text. 14px floor, scaled
    // with the image so the burn stays legible at full resolution (a fixed
    // 14px on a 1920px frame reads as ~4px on screen).
    const fontPx = Math.max(14, Math.round(w / 70));
    const barH = fontPx + Math.round(fontPx * 0.9);
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(0, h - barH, w, barH);
    ctx.fillStyle = "#ffffff";
    ctx.font = `${fontPx}px system-ui, sans-serif`;
    ctx.textBaseline = "middle";
    ctx.fillText(stamp, Math.round(fontPx * 0.6), h - barH / 2, w - fontPx);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY)
    );
    if (!blob) throw new Error("Couldn't process that image.");
    return { blob, caption: stamp };
  } finally {
    revoke();
  }
}

interface Pending {
  key: number;
  previewUrl: string;
  angle: PhotoAngle | null;
}

/**
 * Position glyph for a vehicle-view slot. Odometer, keys, and VIN use their
 * own evidence icons because they are not exterior vehicle views.
 */
const ANGLE_DOT: Record<
  Exclude<PhotoAngle, "odometer" | "keys" | "vin">,
  { cx: number; cy: number }
> = {
  front: { cx: 16, cy: 4 },
  right: { cx: 27, cy: 24 },
  rear: { cx: 16, cy: 44 },
  left: { cx: 5, cy: 24 },
  top: { cx: 16, cy: 24 },
};

function AngleGlyph({ angle }: { angle: PhotoAngle }) {
  if (angle === "odometer") {
    return <Gauge className="size-7 shrink-0" weight="regular" aria-hidden="true" />;
  }
  if (angle === "keys") {
    return <Key className="size-7 shrink-0" weight="regular" aria-hidden="true" />;
  }
  if (angle === "vin") {
    return <Barcode className="size-7 shrink-0" weight="regular" aria-hidden="true" />;
  }
  const dot = ANGLE_DOT[angle];
  return (
    <svg viewBox="0 0 32 48" className="h-9 w-6 shrink-0" aria-hidden="true">
      {/* top-view car body */}
      <rect x="9" y="7" width="14" height="34" rx="6" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.45" />
      {/* windshield + rear glass hints */}
      <line x1="10.5" y1="16" x2="21.5" y2="16" stroke="currentColor" strokeWidth="1" opacity="0.35" />
      <line x1="10.5" y1="33" x2="21.5" y2="33" stroke="currentColor" strokeWidth="1" opacity="0.35" />
      {/* where to stand */}
      <circle cx={dot.cx} cy={dot.cy} r="3.5" fill="currentColor" />
    </svg>
  );
}

export function PhotoSection({
  token,
  phase,
  loadNumber,
  coords,
  photos,
  onPhotosChange,
  photoCap,
  signed,
  onPhaseSigned,
  onPendingChange,
}: {
  token: string;
  phase: InspectionPhase;
  loadNumber: string | null;
  coords: { lat: number; lng: number } | null;
  photos: InspectPhoto[];
  onPhotosChange: React.Dispatch<React.SetStateAction<InspectPhoto[]>>;
  photoCap: number;
  /** Optimistic local flag once sign succeeded — hides the delete affordances. */
  signed: boolean;
  onPhaseSigned: () => void;
  /** Uploads-in-flight count → parent, so the sign step can block submit while
   *  a photo is still uploading (F10 — a late 409 after sign is silent loss). */
  onPendingChange?: (count: number) => void;
}) {
  const staging = usePhotoStaging();
  const [pending, setPending] = React.useState<Pending[]>([]);
  const [capNotice, setCapNotice] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  // One hidden input per capture path: the checklist input is single-shot and
  // tagged with the slot's angle at pick time; the free input stays multiple.
  const angleInputRef = React.useRef<HTMLInputElement | null>(null);
  const pickAngleRef = React.useRef<PhotoAngle | null>(null);
  const keyRef = React.useRef(0);
  // Report in-flight count up (F10). Effect (not render-time call) keeps it out
  // of the render pass.
  React.useEffect(() => {
    onPendingChange?.(pending.length);
  }, [pending.length, onPendingChange]);
  // Room check needs the CURRENT count at pick time without a render-time ref
  // write (React Compiler) — track pending count in a ref updated in handlers.
  const photosLenRef = React.useRef(photos.length);
  React.useEffect(() => {
    photosLenRef.current = photos.length;
  }, [photos.length]);

  const total = photos.length + pending.length;
  const capReached = total >= photoCap;

  const buildStamp = (angle: PhotoAngle | null) => {
    const parts = [
      phase,
      ...(angle ? [PHOTO_ANGLE_LABELS[angle]] : []),
      `Load ${loadNumber ?? "—"}`,
      new Date().toLocaleString(),
    ];
    if (coords) parts.push(`${coords.lat.toFixed(5)},${coords.lng.toFixed(5)}`);
    return parts.join(" · ");
  };

  const handleAlreadySigned = (message: string): boolean => {
    if (message.includes("already been signed")) {
      onPhaseSigned();
      return true;
    }
    return false;
  };

  const uploadOne = async (file: File, angle: PhotoAngle | null) => {
    const key = ++keyRef.current;
    const stagingId = `${token}:${key}:${angle ?? "extra"}`;
    const previewUrl = URL.createObjectURL(file);
    setPending((p) => [...p, { key, previewUrl, angle }]);
    let staged = false;
    try {
      const { blob, caption } = await reencodeWithStamp(file, buildStamp(angle));

      // Stage the ENCODED bytes before the first attempt. Until the server
      // acknowledges this photo, the staging store holds the only durable copy
      // — an app kill here used to lose a shot the driver believed they took.
      await staging.stage(stagingId, blob, angle);
      staged = true;

      const fd = new FormData();
      fd.append("token", token);
      fd.append("file", new File([blob], `photo-${Date.now()}.jpg`, { type: "image/jpeg" }));
      fd.append("caption", caption);
      if (angle) fd.append("angle", angle);
      const res = await requestJson<{ photo: InspectPhoto }>("/api/inspect/photo", {
        method: "POST",
        body: fd,
      });
      onPhotosChange((prev) => [...prev, res.photo]);
      // Acknowledged: R2 is now the canonical copy, so drop the staged bytes.
      await staging.release(stagingId);
      staged = false;
    } catch (e) {
      const message = e instanceof Error ? e.message : "Upload failed";
      if (!handleAlreadySigned(message)) {
        if (message.includes("Photo limit")) setCapNotice(true);
        toast.error(message);
      }
    } finally {
      URL.revokeObjectURL(previewUrl);
      setPending((p) => p.filter((x) => x.key !== key));
      // A photo the server rejected outright (cap reached, phase already
      // signed) is never going to succeed, so its bytes are dead weight. A
      // network failure leaves them staged for the recovery path.
      if (staged && capNotice) await staging.release(stagingId);
    }
  };

  const onPick: React.ChangeEventHandler<HTMLInputElement> = async (e) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = ""; // allow re-picking the same file
    const room = Math.max(0, photoCap - (photosLenRef.current + pending.length));
    if (files.length > room) setCapNotice(true);
    // Serial: one re-encode + upload at a time (memory + cell bandwidth).
    for (const file of files.slice(0, room)) {
      await uploadOne(file, null);
    }
  };

  /** Checklist slot capture: single shot, tagged with the slot's angle. */
  const onAnglePick: React.ChangeEventHandler<HTMLInputElement> = async (e) => {
    const file = (e.target.files ?? [])[0];
    e.target.value = "";
    const angle = pickAngleRef.current;
    if (!file) return;
    const room = Math.max(0, photoCap - (photosLenRef.current + pending.length));
    if (room === 0) {
      setCapNotice(true);
      return;
    }
    await uploadOne(file, angle);
  };

  const openAngleCamera = (angle: PhotoAngle) => {
    pickAngleRef.current = angle;
    angleInputRef.current?.click();
  };

  const angleCount = (angle: PhotoAngle) =>
    photos.filter((p) => p.angle === angle).length +
    pending.filter((p) => p.angle === angle).length;
  const exteriorDone = EXTERIOR_ANGLES.filter((a) => angleCount(a) > 0).length;

  const deletePhoto = async (id: string) => {
    try {
      await requestJson<{ ok: true }>(
        `/api/inspect/photo?token=${encodeURIComponent(token)}&id=${encodeURIComponent(id)}`,
        { method: "DELETE" }
      );
      onPhotosChange((prev) => prev.filter((p) => p.id !== id));
      setCapNotice(false);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Couldn't delete photo";
      if (!handleAlreadySigned(message)) toast.error(message);
    }
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-foreground">Photos</h2>
        <span className="text-xs tabular-nums text-muted-foreground">
          {total}/{photoCap}
        </span>
      </div>
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {pending.length > 0
          ? `${pending.length} ${pending.length === 1 ? "photo is" : "photos are"} uploading.`
          : photos.length > 0
            ? `${photos.length} ${photos.length === 1 ? "photo" : "photos"} uploaded.`
            : "No photos uploaded."}
      </p>

      {!signed && (
        <>
          {/* Hidden inputs: checklist slots capture ONE tagged shot; the free
              "More photos" path keeps multi-select. Both open the SYSTEM camera
              (capture=environment) — reliable in every Telegram WebView, unlike
              a getUserMedia overlay camera. */}
          <input
            ref={angleInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={onAnglePick}
            aria-label="Take angle photo"
          />
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            capture="environment"
            multiple
            className="hidden"
            onChange={onPick}
            disabled={capReached}
            aria-label="Add photos"
          />

          {/* Guided eight-photo checklist (S5): odometer, five vehicle views,
              keys, and VIN. A slot with ≥1 shot reads done; tapping it again
              appends another shot with the same evidence label. */}
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-muted-foreground">Walk-around</p>
            <span className="text-xs tabular-nums text-muted-foreground">
              {exteriorDone}/{EXTERIOR_ANGLES.length} views
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {PHOTO_ANGLES.map(
              (angle) => {
                const count = angleCount(angle);
                const done = count > 0;
                return (
                  <button
                    key={angle}
                    type="button"
                    onClick={() => openAngleCamera(angle)}
                    disabled={capReached}
                    aria-label={`${done ? "Add another" : "Take"} ${PHOTO_ANGLE_LABELS[angle]} photo`}
                    className={`flex min-h-20 flex-col items-center justify-center gap-1 rounded-lg border p-2 text-center disabled:opacity-50 ${
                      done
                        ? "border-success-fill/40 bg-success-bg text-foreground"
                        : "border-dashed border-input text-muted-foreground hover:border-ring hover:text-foreground"
                    }`}
                  >
                    <span className="relative">
                      <AngleGlyph angle={angle} />
                      {done && (
                        <span className="absolute -top-1 -right-2 flex size-4 items-center justify-center rounded-full bg-success-fill text-[rgb(var(--tma-color-ink-inverse)/1)]">
                          <Check className="size-3" weight="bold" />
                        </span>
                      )}
                    </span>
                    <span className="text-xs leading-tight font-medium tabular-nums">
                      {PHOTO_ANGLE_LABELS[angle]}
                      {count > 1 ? ` ×${count}` : ""}
                    </span>
                  </button>
                );
              }
            )}
          </div>

          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={capReached}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-lg border-2 border-dashed border-input text-sm font-medium text-muted-foreground hover:border-ring hover:text-foreground disabled:opacity-50"
          >
            <Camera className="size-5" weight="bold" />
            More photos
          </button>
        </>
      )}

      {(capReached || capNotice) && (
        <p
          className="text-xs text-warning"
          role="status"
          aria-live="polite"
        >
          Photo limit reached ({photoCap} per phase).
        </p>
      )}

      {(photos.length > 0 || pending.length > 0) && (
        <div className="grid grid-cols-3 gap-2">
          {photos.map((p) => (
            <div key={p.id} className="relative aspect-square overflow-hidden rounded-md border border-border">
              {/* Token-scoped 302 to a presigned URL — next/image can't proxy it. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`/api/inspect/photo?token=${encodeURIComponent(token)}&id=${encodeURIComponent(p.id)}`}
                alt={p.caption ?? "Inspection photo"}
                className="h-full w-full object-cover"
                loading="lazy"
              />
              {!signed && (
                <button
                  type="button"
                  aria-label="Delete photo"
                  onClick={() => deletePhoto(p.id)}
                  className="group absolute top-0 right-0 flex size-[var(--tma-touch-target-min,2.75rem)] items-center justify-center rounded-md text-white outline-none"
                >
                  <span
                    data-focus-visual
                    className="flex size-7 items-center justify-center rounded-full bg-black/70 ring-offset-2 ring-offset-black group-focus-visible:ring-2 group-focus-visible:ring-white"
                  >
                    <X className="size-4" weight="bold" />
                  </span>
                </button>
              )}
            </div>
          ))}
          {pending.map((p) => (
            <div key={p.key} className="relative aspect-square overflow-hidden rounded-md border border-border">
              {/* Local object URL while the upload is in flight. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.previewUrl} alt="Uploading photo" className="h-full w-full object-cover opacity-60" />
              <span className="absolute inset-0 flex items-center justify-center">
                <CircleNotch className="size-6 animate-spin text-white drop-shadow" />
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
