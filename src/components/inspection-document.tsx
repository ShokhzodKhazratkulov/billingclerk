/**
 * eBOL document (Phase 1b) — the printable Bill of Lading (screen + print-to-
 * PDF are the SAME artifact; print rules live in globals.css @media print,
 * keyed off .print-document, shared with the invoice/statement).
 *
 * Pure presentational: takes a fully-assembled InspectionVM (server-built by
 * inspection-read.ts) and renders it. Div/grid layout only (the bare-<table>
 * lint ban applies here — this is not in the exemption list, and nothing here
 * needs table semantics). Images (photos + signatures) are served BY ID
 * through the org-scoped /api/inspections/photo route — the VM never carries a
 * storage key (audit #1). `onImageSettled` fires once per <img> load OR error
 * so the print page can gate its Print button on photos actually being on the
 * page (photos ARE content on a condition report). No money anywhere.
 */
import * as React from "react";

import {
  DAMAGE_CODES,
  DAMAGE_CODE_LIST,
  INSPECTION_CONDITION_LABELS,
  type DamageCode,
  type InspectionCondition,
  type InspectionPhase,
  type InspectionVM,
} from "@/lib/inspection-shared";
import { DamageMarker, FRAME_VIEWS, VehicleFrame, recognizeFrameBodyType, frameDims, type FrameView } from "@/lib/vehicle-frames";
import { conditionStatement } from "@/lib/inspection-attestation-copy";
import {
  BOL_NOTICE,
  BOL_TERMS,
  BOL_TERMS_PREAMBLE,
  DELIVERY_RELEASE_TEXT,
  EBOL_CONSENT_TEXT,
  ORIGIN_AGREEMENT_TEXT,
  SECTION_C_TEXT,
} from "@/lib/inspection-terms";

const DASH = "—";

function fmtDateTime(iso: string | null): string {
  if (!iso) return DASH;
  const d = new Date(iso);
  return isNaN(d.getTime()) ? DASH : d.toLocaleString();
}

function fmtCoords(lat: number | null, lng: number | null): string | null {
  if (lat == null || lng == null) return null;
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

/**
 * A coordinate, with WHEN the fix was taken and how accurate it was.
 *
 * A bare lat/lng on a bill of lading reads as "where this was signed, then".
 * The device supplies a last-known position, so the fix can predate the
 * signature by a long way, and an adjuster reading a point far from the stop
 * will impeach the whole record rather than the coordinate. Saying when it was
 * taken is what lets a reader judge it instead of guessing.
 *
 * A row signed before provenance existed prints the coordinate alone — no
 * invented timestamp, because that would manufacture the confidence this is
 * meant to remove.
 */
function withLocationProvenance(
  coords: string | null,
  phase: { locationAt: string | null; locationAccuracyM: number | null }
): string | null {
  if (!coords) return null;
  const parts: string[] = [];
  if (phase.locationAt) parts.push(`fix taken ${fmtDateTime(phase.locationAt)}`);
  if (phase.locationAccuracyM != null) {
    parts.push(`±${Math.round(phase.locationAccuracyM)} m`);
  }
  return parts.length ? `${coords} (${parts.join(", ")})` : coords;
}

function conditionsLine(conditions: InspectionCondition[]): string {
  return conditions.length
    ? conditions.map((c) => INSPECTION_CONDITION_LABELS[c]).join(", ")
    : "None noted";
}

/**
 * The same list, but NULL when nothing was recorded rather than "None noted".
 *
 * `conditionsLine` fills a labelled row, where "None noted" is the right answer.
 * `conditionStatement` is deciding which of four sentences to print, and the
 * string "None noted" is truthy — feeding it that would print a limitation
 * sentence reading "An inspection limitation was recorded (None noted)" on
 * every clean bill of lading. Separate function, separate contract.
 */
function recordedConditionsList(conditions: InspectionCondition[]): string | null {
  return conditions.length
    ? conditions.map((c) => INSPECTION_CONDITION_LABELS[c]).join(", ")
    : null;
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
      {children}
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="text-[13px] leading-5 text-foreground">
      <span className="text-muted-foreground">{label}: </span>
      {value ?? DASH}
    </div>
  );
}

/** One phase's photo grid — captions under each, page-break safe. */
function PhotoGrid({
  photos,
  onImageSettled,
}: {
  photos: InspectionVM["photos"];
  onImageSettled?: () => void;
}) {
  if (photos.length === 0) return <div className="text-[13px] text-muted-foreground">No photos.</div>;
  return (
    <div className="grid grid-cols-3 gap-2">
      {photos.map((p) => (
        <figure key={p.id} className="break-inside-avoid">
          {/* Presigned 302 from our own org-scoped route — next/image can't proxy it. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/api/inspections/photo?id=${encodeURIComponent(p.id)}`}
            alt={p.caption ?? "Inspection photo"}
            className="aspect-[4/3] w-full rounded-sm border border-border object-cover"
            onLoad={onImageSettled}
            onError={onImageSettled}
          />
          {p.caption && (
            <figcaption className="mt-0.5 text-[9px] leading-3 text-muted-foreground">
              {p.caption}
            </figcaption>
          )}
        </figure>
      ))}
    </div>
  );
}

/**
 * S4 — the BOL's car-frame block (Section B, above the damage entry lists).
 * Renders one schematic per view with markers from BOTH phases (circle =
 * pickup, square = delivery), sharing the SAME numbering the entry lists
 * below use (index within that phase's own damages array) so "marker 3" on
 * the diagram matches "3" in the list. Only views that actually carry a
 * marker are rendered, PLUS the two side views always (SD/Ship.Cars parity —
 * a clean vehicle still shows its silhouette). Pure inline SVG: no JS is
 * needed to print this section.
 */
function FrameBlock({
  vehicleType,
  vehicleInfo,
  pickupDamages,
  deliveryDamages,
}: {
  vehicleType: string | null;
  vehicleInfo: string | null;
  pickupDamages: InspectionVM["damages"];
  deliveryDamages: InspectionVM["damages"];
}) {
  const recognition = recognizeFrameBodyType(vehicleType, vehicleInfo);
  const bodyType = recognition.bodyType;
  const numberedPickup = pickupDamages.map((d, i) => ({ ...d, n: i + 1 }));
  const numberedDelivery = deliveryDamages.map((d, i) => ({ ...d, n: i + 1 }));

  const viewsWithMarkers = new Set<FrameView>();
  for (const d of [...numberedPickup, ...numberedDelivery]) {
    if (d.view) viewsWithMarkers.add(d.view);
  }
  // Always show both side views (SD parity: a clean load still shows the
  // vehicle outline), plus any other view that carries at least one marker.
  const viewsToRender = FRAME_VIEWS.filter(
    (v) => v.value === "left" || v.value === "right" || viewsWithMarkers.has(v.value)
  );

  return (
    <div className="break-inside-avoid space-y-2">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {viewsToRender.map(({ value, label }) => {
          const dims = frameDims(bodyType, value);
          const pickupOnView = numberedPickup.filter((d) => d.view === value && d.x != null && d.y != null);
          const deliveryOnView = numberedDelivery.filter(
            (d) => d.view === value && d.x != null && d.y != null
          );
          return (
            <figure key={value} className="break-inside-avoid">
              <VehicleFrame bodyType={bodyType} view={value} className="w-full text-foreground">
                {pickupOnView.map((d) => (
                  <DamageMarker
                    key={d.id}
                    x={d.x as number}
                    y={d.y as number}
                    n={d.n}
                    phase="Pickup"
                    width={dims.w}
                    height={dims.h}
                  />
                ))}
                {deliveryOnView.map((d) => (
                  <DamageMarker
                    key={d.id}
                    x={d.x as number}
                    y={d.y as number}
                    n={d.n}
                    phase="Delivery"
                    width={dims.w}
                    height={dims.h}
                  />
                ))}
              </VehicleFrame>
              <figcaption className="mt-0.5 text-center text-[9px] font-medium uppercase tracking-wide text-muted-foreground">
                {label}
              </figcaption>
            </figure>
          );
        })}
      </div>
      <p className="text-[9px] leading-4 text-muted-foreground">
        ● Circles — pickup damages · ■ Squares — delivery damages
      </p>
      {/*
        The honest caption, and it says something DIFFERENT when the vehicle was
        not recognized. Both cases draw the same sedan outline, so without this
        the document presents a guess with the same confidence as a match — the
        failure a real Ship.Cars BOL in this project's evidence demonstrates,
        drawing an F-450 dually as a four-door sedan for a claims adjuster.
      */}
      <p className="text-[9px] leading-4 text-muted-foreground">
        {recognition.recognized
          ? `${bodyType} outline · schematic, not to scale`
          : "Generic outline · this vehicle's body type was not identified · schematic, not to scale"}
      </p>
    </div>
  );
}

function DamageEntries({
  title,
  entries,
  photos,
  phase,
  attestedAt,
  recordedConditions,
}: {
  title: string;
  entries: InspectionVM["damages"];
  photos: InspectionVM["photos"];
  /** Selects WHICH sentence, because this component renders once per phase and
   *  the delivery author is not the driver. Never a default inside it. */
  phase: InspectionPhase;
  attestedAt: string | null;
  /** THIS phase's chips, pre-formatted. Per phase, never shared: one row spans
   *  both, and a snowy origin must not caption a clear delivery. */
  recordedConditions: string | null;
}) {
  const closeUpCount = (damageId: string) =>
    photos.filter((p) => p.damageId === damageId).length;
  // FOUR honest states now, decided in a pure module. The old single line —
  // "No condition exceptions recorded." — read like a positive claim about the
  // vehicle, which was right, over a claim the driver had never actually made,
  // which was the defect: a clean car and a car nobody looked at printed the
  // same words. The fourth state is the car nobody could SEE: it prints the
  // limitation the driver recorded instead of the neutral line, which would
  // deny a report that exists, or the attested line, which the server refuses
  // to record for exactly this row.
  const statement = conditionStatement({
    phase,
    entryCount: entries.length,
    printedInstant: attestedAt ? fmtDateTime(attestedAt) : null,
    recordedConditions,
  });
  return (
    <div className="break-inside-avoid space-y-1">
      <div className="text-[12px] font-semibold text-foreground">{title}</div>
      {statement.kind !== "entries" ? (
        <div className="text-[13px] text-muted-foreground">{statement.sentence}</div>
      ) : (
        entries.map((d, i) => (
          <div key={d.id} className="text-[13px] leading-5 text-foreground">
            {/* Shared numbering with the frame diagram above — index within
                THIS phase's own damages array, matching each marker's `n`. */}
            <span className="mr-1 inline-flex size-4 items-center justify-center rounded-full border border-border text-[9px] font-semibold text-muted-foreground">
              {i + 1}
            </span>
            <span className="font-mono font-semibold">{d.code}</span>{" "}
            {DAMAGE_CODES[d.code as DamageCode] ?? d.code}
            {d.area && <span> — {d.area}</span>}
            {d.note && <span className="text-muted-foreground"> ({d.note})</span>}
            {closeUpCount(d.id) > 0 && (
              <span className="text-muted-foreground">
                {" "}
                · {closeUpCount(d.id)} close-up{closeUpCount(d.id) === 1 ? "" : "s"}
              </span>
            )}
          </div>
        ))
      )}
    </div>
  );
}

/** A signature block: drawn image (when present), typed name, date. */
function SignatureBlock({
  role,
  present,
  inspectionId,
  signatureRole,
  name,
  date,
  onImageSettled,
}: {
  role: string;
  present: boolean;
  inspectionId: string;
  signatureRole: "consignor" | "pickupDriver" | "consignee";
  name: string | null;
  date: string | null;
  onImageSettled?: () => void;
}) {
  return (
    <div className="break-inside-avoid">
      {/* White paper chip in ALL modes (F5): signature ink is a near-black
          constant on a transparent PNG, so a themed/dark backdrop would make it
          near-invisible on the org-side BOL. A white, padded, rounded strip
          keeps it legible on screen (light + dark) and print-safe. */}
      <div className="flex h-16 items-end rounded-sm border-b border-foreground/60 bg-white p-1">
        {present && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={`/api/inspections/photo?inspectionId=${encodeURIComponent(inspectionId)}&role=${signatureRole}`}
            alt={`${role} signature`}
            className="max-h-14 max-w-full object-contain"
            onLoad={onImageSettled}
            onError={onImageSettled}
          />
        )}
      </div>
      <div className="mt-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {role}
      </div>
      <div className="text-[13px] text-foreground">{name ?? DASH}</div>
      <div className="text-[11px] text-muted-foreground">{fmtDateTime(date)}</div>
    </div>
  );
}

export function InspectionDocument({
  vm,
  onImageSettled,
}: {
  vm: InspectionVM;
  onImageSettled?: () => void;
}) {
  const { company, load, pickup, delivery } = vm;
  const byPhase = (phase: InspectionPhase) => ({
    photos: vm.photos.filter((p) => p.phase === phase),
    damages: vm.damages.filter((d) => d.phase === phase),
  });
  const pickupItems = byPhase("Pickup");
  const deliveryItems = byPhase("Delivery");
  const pickupCoords = fmtCoords(pickup.lat, pickup.lng);
  const deliveryCoords = fmtCoords(delivery.lat, delivery.lng);
  const pickupCoordsLine = withLocationProvenance(pickupCoords, pickup);
  const deliveryCoordsLine = withLocationProvenance(deliveryCoords, delivery);

  return (
    <article className="print-document rounded-lg border border-border bg-background p-8 text-foreground">
      {/* Header: carrier identity (left) / BILL OF LADING + load meta (right) */}
      <header className="flex flex-col gap-6 border-b border-border pb-6 sm:flex-row sm:items-start sm:justify-between break-inside-avoid">
        <div className="flex flex-col gap-0.5">
          <div className="text-lg font-semibold text-foreground">{company.name}</div>
          {company.address && <div className="text-[13px] leading-5">{company.address}</div>}
          {company.phone && <div className="text-[13px] leading-5">{company.phone}</div>}
          {company.usDot && (
            <div className="text-[13px] leading-5 text-muted-foreground">USDOT {company.usDot}</div>
          )}
        </div>
        <div className="flex flex-col gap-1 sm:items-end sm:text-right">
          <div className="text-2xl font-bold uppercase tracking-wide text-foreground">
            Bill of Lading
          </div>
          <div className="text-[11px] font-semibold text-foreground">{BOL_NOTICE}</div>
          <div className="text-[13px]">
            <span className="text-muted-foreground">Load #</span>{" "}
            <span className="font-medium tabular-nums">{load.loadNumber ?? DASH}</span>
          </div>
          <div className="text-[13px]">
            <span className="text-muted-foreground">Driver</span> {load.driverName ?? DASH}
            {load.driverPhone && <span className="text-muted-foreground"> · {load.driverPhone}</span>}
          </div>
          <div className="text-[11px] text-muted-foreground">Created {fmtDateTime(vm.createdAt)}</div>
        </div>
      </header>

      {/* Section A — vehicle + origin/destination columns */}
      <section className="border-b border-border py-5 break-inside-avoid">
        <SectionTitle>Section A — Vehicle &amp; Stops</SectionTitle>
        <div className="mt-1 text-[13px] leading-5 text-foreground">
          <span className="font-medium">{load.vehicleInfo ?? "Vehicle"}</span>
          {load.vehicleColor && <span> · {load.vehicleColor}</span>}
          {load.vehicleType && <span> · {load.vehicleType}</span>}
          {load.vin && (
            <span className="text-muted-foreground">
              {" "}
              · VIN <span className="font-mono text-foreground">{load.vin}</span>
            </span>
          )}
        </div>
        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-0.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Origin
            </div>
            <Row label="Consignor" value={pickup.consignorName} />
            <Row label="Phone" value={pickup.consignorPhone} />
            <Row label="Address" value={load.origin} />
            <Row
              label="Odometer"
              value={pickup.odometer != null ? pickup.odometer.toLocaleString() : DASH}
            />
            <Row label="Signed" value={fmtDateTime(pickup.signedAt)} />
            {pickupCoordsLine && <Row label="GPS" value={pickupCoordsLine} />}
          </div>
          <div className="space-y-0.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Destination
            </div>
            <Row label="Consignee" value={delivery.consigneeName} />
            <Row label="Phone" value={delivery.consigneePhone} />
            <Row label="Address" value={load.destination} />
            <Row
              label="Odometer"
              value={delivery.odometer != null ? delivery.odometer.toLocaleString() : DASH}
            />
            <Row label="Signed" value={fmtDateTime(delivery.signedAt)} />
            {deliveryCoordsLine && <Row label="GPS" value={deliveryCoordsLine} />}
            {(delivery.keysCount != null ||
              delivery.remotesCount != null ||
              delivery.headrestsCount != null) && (
              <Row
                label="Keys / Remotes / Headrests"
                value={`${delivery.keysCount ?? DASH} / ${delivery.remotesCount ?? DASH} / ${delivery.headrestsCount ?? DASH}`}
              />
            )}
          </div>
        </div>
      </section>

      {/* Section B — frame diagram, damage legend, entries, conditions, photos */}
      <section className="border-b border-border py-5">
        <SectionTitle>Section B — Condition Report</SectionTitle>

        <div className="mt-2">
          <FrameBlock
            vehicleType={load.vehicleType}
            vehicleInfo={load.vehicleInfo ?? null}
            pickupDamages={pickupItems.damages}
            deliveryDamages={deliveryItems.damages}
          />
        </div>

        <div className="mt-3 break-inside-avoid rounded-sm border border-border p-2">
          <div className="grid grid-cols-3 gap-x-3 gap-y-0.5 sm:grid-cols-4">
            {DAMAGE_CODE_LIST.map((c) => (
              <div key={c} className="text-[9px] leading-4 text-muted-foreground">
                <span className="font-mono font-semibold text-foreground">{c}</span>{" "}
                {DAMAGE_CODES[c]}
              </div>
            ))}
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <DamageEntries
            title="Driver's assessment at origin"
            entries={pickupItems.damages}
            photos={pickupItems.photos}
            phase="Pickup"
            attestedAt={pickup.conditionNoDamageAt}
            recordedConditions={recordedConditionsList(pickup.conditions)}
          />
          <DamageEntries
            title="Consignee's exception at destination"
            entries={deliveryItems.damages}
            photos={deliveryItems.photos}
            phase="Delivery"
            attestedAt={delivery.conditionNoDamageAt}
            recordedConditions={recordedConditionsList(delivery.conditions)}
          />
        </div>

        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2 break-inside-avoid">
          <Row label="Conditions at origin" value={conditionsLine(pickup.conditions)} />
          <Row label="Conditions at destination" value={conditionsLine(delivery.conditions)} />
        </div>

        <div className="mt-4 space-y-4">
          <div>
            <div className="mb-1 text-[12px] font-semibold text-foreground">
              Photos at origin ({pickupItems.photos.length})
            </div>
            <PhotoGrid photos={pickupItems.photos} onImageSettled={onImageSettled} />
          </div>
          <div>
            <div className="mb-1 text-[12px] font-semibold text-foreground">
              Photos at destination ({deliveryItems.photos.length})
            </div>
            <PhotoGrid photos={deliveryItems.photos} onImageSettled={onImageSettled} />
          </div>
        </div>
      </section>

      {/* Section C — liability, free text, agreements, signatures */}
      <section className="border-b border-border py-5">
        <SectionTitle>Section C — Liability &amp; Signatures</SectionTitle>
        <p className="mt-1 text-[11px] leading-4 text-muted-foreground">{SECTION_C_TEXT}</p>

        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2 break-inside-avoid">
          <div>
            <div className="text-[12px] font-semibold text-foreground">Driver comments (origin)</div>
            <p className="text-[13px] leading-5 whitespace-pre-line text-foreground">
              {pickup.comments ?? DASH}
            </p>
          </div>
          <div>
            <div className="text-[12px] font-semibold text-foreground">
              Exception by consignee (destination)
            </div>
            <p className="text-[13px] leading-5 whitespace-pre-line text-foreground">
              {delivery.exception ?? DASH}
            </p>
          </div>
        </div>

        <div className="mt-4 break-inside-avoid">
          <p className="text-[11px] leading-4 text-muted-foreground">{ORIGIN_AGREEMENT_TEXT}</p>
          <div className="mt-3 grid grid-cols-2 gap-6">
            <SignatureBlock
              role="Consignor"
              present={vm.signatures.consignor}
              inspectionId={vm.id}
              signatureRole="consignor"
              name={pickup.consignorName}
              date={pickup.signedAt}
              onImageSettled={onImageSettled}
            />
            <SignatureBlock
              role="Driver"
              present={vm.signatures.pickupDriver}
              inspectionId={vm.id}
              signatureRole="pickupDriver"
              name={load.driverName}
              date={pickup.signedAt}
              onImageSettled={onImageSettled}
            />
          </div>
        </div>

        <div className="mt-5 break-inside-avoid">
          <p className="text-[11px] leading-4 text-muted-foreground">{DELIVERY_RELEASE_TEXT}</p>
          <div className="mt-3 grid grid-cols-2 gap-6">
            <SignatureBlock
              role="Consignee"
              present={vm.signatures.consignee}
              inspectionId={vm.id}
              signatureRole="consignee"
              name={delivery.consigneeName}
              date={delivery.signedAt}
              onImageSettled={onImageSettled}
            />
          </div>
        </div>
      </section>

      {/* Terms & Conditions */}
      <section className="pt-5">
        <SectionTitle>Terms &amp; Conditions</SectionTitle>
        <p className="mt-1 text-[10px] leading-4 text-muted-foreground">{BOL_TERMS_PREAMBLE}</p>
        <ol className="mt-1 list-decimal space-y-0.5 pl-4 text-[10px] leading-4 text-muted-foreground">
          {BOL_TERMS.map((t, i) => (
            <li key={i}>{t}</li>
          ))}
        </ol>
        <p className="mt-2 text-[10px] leading-4 text-muted-foreground">{EBOL_CONSENT_TEXT}</p>
      </section>
    </article>
  );
}
