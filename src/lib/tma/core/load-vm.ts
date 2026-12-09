/**
 * Load list view models — server response → render-ready props.
 *
 * Pure functions. Components never shape data, which is what lets the same
 * decisions drive React today and React Native later without being reimplemented
 * in markup.
 *
 * Money arrives as integer CENTS and stays that way; formatting is the caller's
 * job via formatUSD. A null amount means UNKNOWN and must render as "—", never
 * as $0.00 — a driver seeing zero pay would reasonably think they are working
 * for free (C-5: never coerce an absent amount to zero).
 */

import type { Cents } from "../../money";

export type LoadPipelineStage = "assigned" | "picked-up" | "delivered";

export interface TmaLoadSource {
  id: string;
  loadNumber: string | null;
  status: string;
  origin: string;
  destination: string;
  pickupDate: string | null;
  deliveryDate: string | null;
  promisedDeliveryDate: string | null;
  vehicleInfo: string | null;
  vehicleColor: string | null;
  vin: string | null;
  delayReason: string | null;
  driverPayCents: number | null;
  codAmountCents: number | null;
  isCod: boolean;
  inspection: {
    status: string;
    pickupSignedAt: string | null;
    deliverySignedAt: string | null;
  } | null;
}

export interface LoadCardVM {
  id: string;
  title: string;
  /** "2024 Porsche Macan · Chalk" — empty string when nothing is known. */
  vehicle: string;
  vin: string | null;
  origin: string;
  destination: string;
  stage: LoadPipelineStage;
  statusLabel: string;
  /** Driver's share in integer cents, or null when unknown. */
  payCents: Cents | null;
  /** Cash the driver collects at delivery, in integer cents. Null unless COD. */
  codCents: Cents | null;
  isCod: boolean;
  /** Days until promised delivery: negative is overdue, null when unscheduled. */
  dueInDays: number | null;
  dueLabel: string | null;
  delayReason: string | null;
  pickupSigned: boolean;
  deliverySigned: boolean;
  /** The phase a driver would capture next, or null when nothing is pending. */
  nextInspectionPhase: "Pickup" | "Delivery" | null;
}

/** Map a server status onto the three-stage pipeline the UI segments by. */
export function pipelineStage(status: string): LoadPipelineStage {
  if (status === "Delivered") return "delivered";
  if (status === "InTransit") return "picked-up";
  return "assigned";
}

const STAGE_LABEL: Record<LoadPipelineStage, string> = {
  assigned: "Assigned",
  "picked-up": "In transit",
  delivered: "Delivered",
};

/**
 * Whole days from `today` until `iso`, or null when either is missing.
 *
 * Compared on the UTC calendar DAY, not by elapsed milliseconds: a delivery
 * promised today is "due today" whether it is 9am or 11pm, and an hours-based
 * comparison would flip it to overdue partway through the afternoon.
 */
export function daysUntil(iso: string | null, today: Date): number | null {
  if (!iso) return null;
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return null;
  const targetDay = Date.UTC(
    target.getUTCFullYear(),
    target.getUTCMonth(),
    target.getUTCDate()
  );
  const todayDay = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return Math.round((targetDay - todayDay) / 86_400_000);
}

function dueLabelFor(stage: LoadPipelineStage, dueInDays: number | null): string | null {
  // A delivered load has no outstanding promise, so a countdown would be noise.
  if (stage === "delivered" || dueInDays === null) return null;
  if (dueInDays === 0) return "Due today";
  if (dueInDays > 0) return `Due in ${dueInDays} day${dueInDays === 1 ? "" : "s"}`;
  const late = Math.abs(dueInDays);
  return `Overdue by ${late} day${late === 1 ? "" : "s"}`;
}

/**
 * Which inspection the driver would run next.
 *
 * A closed (Completed/Voided) inspection has nothing pending. Otherwise pickup
 * comes first until signed, then delivery. Returns null once delivery is signed
 * so a finished load stops advertising work.
 */
export function nextInspectionPhase(source: TmaLoadSource): "Pickup" | "Delivery" | null {
  const inspection = source.inspection;
  if (inspection && (inspection.status === "Completed" || inspection.status === "Voided")) {
    return null;
  }
  if (inspection?.deliverySignedAt) return null;
  if (!inspection?.pickupSignedAt && source.status === "Pending") return "Pickup";
  if (source.status === "InTransit" || source.status === "Delivered") return "Delivery";
  return null;
}

export function toLoadCardVM(source: TmaLoadSource, today: Date): LoadCardVM {
  const stage = pipelineStage(source.status);
  const dueInDays = daysUntil(source.promisedDeliveryDate, today);
  return {
    id: source.id,
    title: source.loadNumber ? `Load ${source.loadNumber}` : "Load",
    vehicle: [source.vehicleInfo, source.vehicleColor].filter(Boolean).join(" · "),
    vin: source.vin,
    origin: source.origin,
    destination: source.destination,
    stage,
    statusLabel: STAGE_LABEL[stage],
    // Normalize UNDEFINED to null at this boundary. An older server build (or
    // any response predating these fields) omits them entirely, and `undefined`
    // slips past a `=== null` check downstream — which rendered a missing
    // driver pay as $0.00, telling a driver they earned nothing (C-5).
    payCents: source.driverPayCents ?? null,
    codCents: source.codAmountCents ?? null,
    isCod: source.isCod === true,
    dueInDays,
    dueLabel: dueLabelFor(stage, dueInDays),
    delayReason: source.delayReason,
    pickupSigned: Boolean(source.inspection?.pickupSignedAt),
    deliverySigned: Boolean(source.inspection?.deliverySignedAt),
    nextInspectionPhase: nextInspectionPhase(source),
  };
}

// ── Today agenda ─────────────────────────────────────────────────────────────

export interface TodayVM {
  /** Loads needing action now — in transit, or picking up today or earlier. */
  active: LoadCardVM[];
  /** Scheduled later. */
  upcoming: LoadCardVM[];
  /** Finished recently, kept for reference. */
  recentlyDelivered: LoadCardVM[];
  /** Total cash the driver is carrying across active COD loads, in cents. */
  codOutstandingCents: Cents;
  /** How many active loads carry COD — drives whether the total is shown. */
  codLoadCount: number;
}

/**
 * Shape the agenda-first home screen.
 *
 * "What do I do next" is the question this answers, so ordering is by urgency
 * rather than by creation: in-transit loads first (already carrying a vehicle),
 * then by promised delivery, soonest first, with unscheduled loads last.
 */
export function toTodayVM(sources: readonly TmaLoadSource[], today: Date): TodayVM {
  const cards = sources.map((source) => toLoadCardVM(source, today));

  const active = cards.filter(
    (card) =>
      card.stage === "picked-up" ||
      (card.stage === "assigned" && card.dueInDays !== null && card.dueInDays <= 0)
  );
  const upcoming = cards.filter(
    (card) => card.stage === "assigned" && !active.includes(card)
  );
  const recentlyDelivered = cards.filter((card) => card.stage === "delivered");

  const byUrgency = (a: LoadCardVM, b: LoadCardVM) => {
    if (a.stage !== b.stage) return a.stage === "picked-up" ? -1 : 1;
    const aDue = a.dueInDays ?? Number.POSITIVE_INFINITY;
    const bDue = b.dueInDays ?? Number.POSITIVE_INFINITY;
    return aDue - bDue;
  };

  // COD money the driver is responsible for RIGHT NOW. Delivered loads are
  // excluded: that cash has already changed hands and belongs to settlement
  // reconciliation, not to a "carrying" figure.
  const codLoads = [...active, ...upcoming].filter(
    (card) => card.isCod && card.codCents !== null
  );

  return {
    active: [...active].sort(byUrgency),
    upcoming: [...upcoming].sort(byUrgency),
    recentlyDelivered,
    codOutstandingCents: codLoads.reduce((total, card) => total + (card.codCents ?? 0), 0),
    codLoadCount: codLoads.length,
  };
}
