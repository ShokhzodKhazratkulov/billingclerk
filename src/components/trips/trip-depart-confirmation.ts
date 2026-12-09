/**
 * HS-8 decision support for departing a Trip stop.
 *
 * `depart_stop` is DELIBERATELY permissive server-side: a dwell-skip (arriving,
 * being turned away, and leaving without touching freight) is legal, so the
 * server must not refuse it. That leaves the client owning the judgement call,
 * and today it offered none — departing a pickup/delivery stop whose vehicle
 * movements were never recorded just succeeded in silence.
 *
 * This is ADVISORY ONLY, not a guard (C-2): confirming proceeds, and no server
 * behaviour depends on it. It exists so the dispatcher/driver is told what they
 * are leaving behind before they leave it.
 *
 * ZERO SERVER IMPORTS (C-8) — pure counting + copy over the Trip detail shape.
 */
import type { TripMovementDetail } from "@/lib/trips/types";

export type UnrecordedStopWork = {
  /** Movements that were meant to be PICKED UP here and have not been. */
  pickups: number;
  /** Movements that were meant to be DELIVERED here and have not been. */
  deliveries: number;
  total: number;
};

/**
 * A movement counts as unrecorded at this stop when the stop is still waiting
 * for the physical event. `Removed` is the movement tombstone (removedAt-backed
 * rows are already filtered out of TripDetail.movements), and a pickup that has
 * reached ANY post-pickup state is recorded — including a delivery-exception
 * one, which is recorded work with a problem, not missing work.
 */
export function unrecordedStopWork(
  stopId: string,
  movements: readonly TripMovementDetail[]
): UnrecordedStopWork {
  let pickups = 0;
  let deliveries = 0;
  for (const movement of movements) {
    if (movement.status === "Removed") continue;
    const pickedUp = movement.status !== "Planned" && movement.status !== "ReadyForPickup";
    if (movement.pickupStopId === stopId && !pickedUp) pickups += 1;
    if (movement.deliveryStopId === stopId && movement.status !== "Delivered") deliveries += 1;
  }
  return { pickups, deliveries, total: pickups + deliveries };
}

function phrase(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export type DepartConfirmation = { title: string; body: string; confirmLabel: string };

/** `null` when nothing at this stop is unrecorded — depart without a prompt. */
export function departConfirmation(
  work: UnrecordedStopWork,
  stopName: string
): DepartConfirmation | null {
  if (work.total === 0) return null;
  const parts: string[] = [];
  if (work.pickups > 0) parts.push(phrase(work.pickups, "pickup", "pickups"));
  if (work.deliveries > 0) parts.push(phrase(work.deliveries, "delivery", "deliveries"));
  const subject = parts.join(" and ");
  const verb = work.total === 1 ? "is" : "are";
  return {
    title: "Depart with unrecorded freight?",
    body: `${subject} at ${stopName} ${verb} not recorded — depart anyway? Departing does not record them, and the Trip stays open for them.`,
    confirmLabel: "Depart anyway",
  };
}
