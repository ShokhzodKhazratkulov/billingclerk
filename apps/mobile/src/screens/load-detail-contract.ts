/**
 * What the Load Detail screen DECIDES.
 *
 * ZERO server imports and zero durable-store imports, so all of it is
 * asserted in node — `apps/mobile` has no React renderer and collects
 * `*.test.ts` only (see `today-next-stop-contract.ts` for the same shape).
 *
 * This module owns four questions the screen used to answer inline in JSX:
 * what the headline says, what the two route-rail rows say, which money
 * rows exist and in what order, and whether the inspection section earns
 * its Midnight-instrument elevation or collapses to one compact line.
 */
import { formatDateUTC, readableStatus } from '@/domain/format';
import { isVehicleSigned, isVehicleWaived } from '@/domain/vehicle-progress';
import type { TimelineStop } from '@/design';
import type { AppRole, Cents, InspectionPhase, MobileLoad } from '@/domain/types';

export type LoadStatusTone = 'info' | 'success' | 'warning';

export interface LoadIdentitySummary {
  loadNumber: string;
  statusLabel: string;
  statusTone: LoadStatusTone;
  /** Vehicle + color, collapsed onto one line — never the second jumbo. */
  vehicleLine: string;
  vinLine: string | null;
  vinAccessibilityLabel: string | null;
  customerName: string;
}

/**
 * ONE headline: the load id. Status moves onto the eyebrow row as a dot +
 * word (`StatusIndicator`), never a standalone pill; vehicle, color, VIN and
 * customer collapse to body/meta lines below it.
 */
export function loadIdentitySummary(load: MobileLoad): LoadIdentitySummary {
  const statusLabel = load.delayReason ? 'At risk' : readableStatus(load.status);
  const statusTone: LoadStatusTone = load.delayReason
    ? 'warning'
    : load.status === 'Delivered'
      ? 'success'
      : 'info';

  const vehicleLine = [
    load.vehicleInfo ?? `${load.vehicles.length || 1} vehicle`,
    load.vehicleColor,
  ]
    .filter((part): part is string => Boolean(part))
    .join(' · ');

  // The whole VIN, and selectable. A gate pass, a bill of lading and a damage
  // claim are each matched on 17 characters, so six of them sends the driver
  // to photograph the windshield and read the rest off the picture.
  const vinLine = load.vin
    ? `VIN ${load.vin}`
    : load.vinLast6
      ? `VIN …${load.vinLast6}`
      : null;
  const vinAccessibilityLabel = load.vin
    ? `VIN ${load.vin.split('').join(' ')}`
    : load.vinLast6
      ? `VIN ending ${load.vinLast6.split('').join(' ')}`
      : null;

  return {
    customerName: load.customerName,
    loadNumber: load.loadNumber ?? 'Unnumbered load',
    statusLabel,
    statusTone,
    vehicleLine,
    vinAccessibilityLabel,
    vinLine,
  };
}

/**
 * The two route-rail rows, pickup then delivery. The dot TONE is now the
 * rail component's own decision from `completed`/`exception` (package A,
 * slop-fix wave A5) — green only once the leg is actually done, amber only
 * for a real exception, muted otherwise — so this only supplies those two
 * booleans (via `timelineStopAccountability`) plus everything else that
 * varies per load: evidence state, dates, address fallback.
 */
export function timelineRailStops(load: MobileLoad): TimelineStop[] {
  const accountability = timelineStopAccountability(load);
  return [
    {
      address: load.originAddress,
      completed: accountability.pickup.completed,
      // Day-grain columns are written at UTC midnight
      // (`src/lib/loads/create.ts`), so the local-timezone formatter showed
      // every US driver the previous day.
      date: formatDateUTC(load.pickupDate),
      evidenceState: load.inspection?.pickupSignedAt ? 'Evidence signed' : 'Evidence due',
      exception: accountability.pickup.exception,
      id: 'pickup',
      kind: 'pickup',
      phoneAvailable: Boolean(load.originContact),
      place: load.origin,
    },
    {
      address: load.destinationAddress,
      completed: accountability.delivery.completed,
      date: formatDateUTC(load.promisedDeliveryDate),
      evidenceState: load.inspection?.deliverySignedAt ? 'Evidence signed' : 'Evidence due',
      exception: accountability.delivery.exception,
      id: 'delivery',
      kind: 'delivery',
      phoneAvailable: Boolean(load.destinationContact),
      place: load.destination,
    },
  ];
}

export type MoneyRowTone = 'default' | 'warning';

export interface LoadMoneyRow {
  id: string;
  label: string;
  /** Cents when the row IS a money amount; formatted via `money.ts`/`formatMoney`
   *  at the render edge, never here (C-5: this module never stringifies money). */
  valueCents: Cents | null;
  /** A status word standing in for an amount (e.g. invoice state) — rendered in
   *  the same right-hand numeric slot, but it is text, never a coerced number. */
  valueText: string | null;
  /**
   * Carries the row's signal on the LABEL side only. The amount stays ink
   * regardless of tone — status/warning never recolors money (C-5 money
   * display law: the dot/word carries state, not the amount's color).
   */
  tone: MoneyRowTone;
}

/** The money/settlement section, flat rows in display order. */
export function loadMoneyRows(load: MobileLoad, role: AppRole): LoadMoneyRow[] {
  const isDriver = role === 'driver';
  const rows: LoadMoneyRow[] = [
    {
      id: 'primary',
      label: isDriver ? 'Your payout' : 'Gross rate',
      tone: 'default',
      valueCents: isDriver ? load.driverPayCents : load.grossRateCents,
      valueText: null,
    },
  ];
  if (load.isCod) {
    rows.push({
      id: 'cod',
      label: 'Collect at delivery',
      tone: 'warning',
      valueCents: load.codAmountCents,
      valueText: null,
    });
  }
  if (!isDriver) {
    rows.push({
      id: 'invoice',
      label: 'Invoice',
      tone: 'default',
      valueCents: null,
      valueText: load.invoiceStatus ?? 'Pending',
    });
  }
  return rows;
}

export interface LoadNoteRow {
  id: string;
  label: string;
  value: string;
}

/**
 * Handoff notes, filtered to what is actually present.
 *
 * The screen used to draw all three rows unconditionally, printing "No
 * pickup notes" / "No delivery notes" as if that were content (M-11).
 * Empty content is not content — this returns only the rows that have
 * something to say, in display order, and the screen hides the whole
 * section when the array is empty.
 */
export function loadHandoffNotes(load: MobileLoad): LoadNoteRow[] {
  const rows: LoadNoteRow[] = [];
  if (load.pickupNotes && load.pickupNotes.trim().length > 0) {
    rows.push({ id: 'pickup', label: 'Pickup', value: load.pickupNotes });
  }
  if (load.deliveryNotes && load.deliveryNotes.trim().length > 0) {
    rows.push({ id: 'delivery', label: 'Delivery', value: load.deliveryNotes });
  }
  if (load.specialInstructions && load.specialInstructions.trim().length > 0) {
    rows.push({ id: 'special', label: 'Special', value: load.specialInstructions });
  }
  return rows;
}

export type InspectionSectionMode = 'prominent' | 'compact';

export interface InspectionSectionContent {
  mode: InspectionSectionMode;
  complete: boolean;
  title: string;
  body: string;
}

/**
 * The compact line's exact words for THIS load's phase — never the generic
 * "what an inspection IS" explainer copy, and never a fourth uppercase
 * overline repeating "PICKUP INSPECTION" over a sentence that would be
 * identical on every load. Reads the plural `inspections` array first, same
 * fallback order `isVehicleSigned` (`domain/vehicle-progress.ts`) already
 * uses, since a legacy single-VIN load's singular `inspection` field is
 * guaranteed null whenever this compact branch fires at all.
 */
function compactInspectionLabel(
  load: MobileLoad,
  phase: InspectionPhase
): string {
  const record = load.inspections?.[0] ?? load.inspection ?? null;
  if (!record) return 'Not started';

  const signedAt = phase === 'Pickup' ? record.pickupSignedAt : record.deliverySignedAt;
  if (!signedAt) return 'Due';

  const signer = load.driver?.name;
  const signedOn = formatDateUTC(signedAt);
  return signer ? `Signed ${signedOn} · ${signer}` : `Signed ${signedOn}`;
}

/**
 * Whether the inspection section earns the Midnight instrument card or
 * collapses to one compact status row.
 *
 * The app's signature diagram surface (`ConditionDiagramPanel`) needs placed
 * marks and a body type per vehicle — data this screen's `MobileLoad` payload
 * does not carry (`MobileInspectionSummary` has no marks/panels; that lives
 * behind the inspection flow, which S4 owns). "Prominent" here means the
 * section keeps its elevated instrument treatment and leads with the real
 * evidence state; "compact" is the true empty case — no vehicle rows and no
 * inspection has ever been recorded for this load — where a full instrument
 * card would be decoration around nothing.
 *
 * `hasUnsentEvidence` gates the prominent branch's "saved evidence remains
 * available offline" clause — it used to print unconditionally whenever
 * `load.inspection` existed, a permanent reassurance about a sync queue that
 * was very often already empty. Pass whether THIS load actually has
 * something queued (`offlineSyncContext.loadIntents[load.id]`).
 */
export function inspectionSectionContent(
  load: MobileLoad,
  phase: InspectionPhase | null,
  hasUnsentEvidence: boolean
): InspectionSectionContent {
  const complete = phase === null;
  const mode: InspectionSectionMode =
    load.vehicles.length > 0 || load.inspection !== null ? 'prominent' : 'compact';
  const title = complete ? 'Inspection complete' : `${phase} inspection`;

  if (mode === 'compact') {
    // `phase` is non-null whenever `complete` is false, and `complete` can
    // never be true in compact mode (it requires `load.inspection` to carry
    // a `deliverySignedAt`, which compact mode's own condition rules out) —
    // the cast documents that rather than re-deriving it.
    const body = complete ? 'Pickup and delivery evidence are signed.' : compactInspectionLabel(load, phase as InspectionPhase);
    return { body, complete, mode, title };
  }

  const body = complete
    ? 'Pickup and delivery evidence are signed.'
    : load.inspection
      ? hasUnsentEvidence
        ? `${readableStatus(load.inspection.status)} · saved evidence remains available offline`
        : readableStatus(load.inspection.status)
      : 'Guided photos, condition notes, damage, and signature';

  return { body, complete, mode, title };
}

export interface StopAccountability {
  completed: boolean;
  exception: boolean;
}

/**
 * Per-stop rail state (ready for the route rail's own `completed`/
 * `exception` prop once package A names it — see the slop-wave B1-office
 * report). `completed` is true once every assigned vehicle's evidence for
 * that leg is signed (multi-vehicle, via the same `isVehicleSigned`/
 * `isVehicleWaived` rules `domain/vehicle-progress.ts` already applies), or
 * the load's own inspection record says so for a legacy single-VIN load with
 * no vehicle rows. `exception` is the load's OWN `delayReason`, carried on
 * the pickup leg only — a delivery leg is never "the reason" for a pickup
 * problem.
 */
export function timelineStopAccountability(load: MobileLoad): {
  pickup: StopAccountability;
  delivery: StopAccountability;
} {
  const legacy = load.vehicles.length === 0;
  const signedFor = (phase: InspectionPhase): boolean =>
    legacy
      ? Boolean(
          phase === 'Pickup' ? load.inspection?.pickupSignedAt : load.inspection?.deliverySignedAt
        )
      : load.vehicles.every(
          (vehicle) => isVehicleWaived(vehicle) || isVehicleSigned(load, vehicle.id, phase)
        );

  return {
    pickup: { completed: signedFor('Pickup'), exception: Boolean(load.delayReason) },
    delivery: { completed: signedFor('Delivery'), exception: false },
  };
}
