import type { InspectionPhase, MobileLoad, MobileVehicle } from './types';

/**
 * Which vehicles on a load still need evidence for a phase.
 *
 * The server gate walks every assigned vehicle before it lets a load advance.
 * The client used to see only the newest inspection, so after the first vehicle
 * was signed it believed the phase was finished, fired the confirm command, and
 * received a correct refusal it could do nothing about — a dead end on any
 * multi-vehicle load. This module is the client's matching view of the same
 * question, so the driver is sent to the next vehicle instead of a red alert.
 *
 * It deliberately answers a WEAKER question than the server: "is this vehicle
 * signed for the phase". Whether the evidence is complete enough stays the
 * server's call. Being slightly optimistic here is safe — it routes the driver
 * INTO the inspection, and the server still refuses if the work is not done.
 */

/** How one vehicle stands against the phase, in the driver's own words. */
export type VehicleAccountability =
  | { state: 'ready' }
  | { state: 'awaiting' }
  | { state: 'reported'; summary: string }
  /**
   * Reported on THIS PHONE, and the office has not been told yet.
   *
   * A separate state from `reported`, for the same reason `stopAccountability`
   * reports `confirmed` and `locallyAccounted` separately and never sums them:
   * one is the server's word and one is this device's, and a row that draws them
   * identically claims dispatch knows about a car dispatch has never heard of.
   * The driver acts on that claim — they stop chasing the vehicle and wait for a
   * waiver that nobody can grant, because the request is still in an outbox.
   */
  | { state: 'reportedLocally'; summary: string }
  | { state: 'waived'; reason: string | null };

export function vehiclesAwaitingInspection(
  load: MobileLoad,
  phase: InspectionPhase
): MobileVehicle[] {
  // A load with no per-vehicle rows is a legacy single-VIN load; it has one
  // implicit vehicle and the old single-inspection behaviour still applies.
  if (load.vehicles.length === 0) return [];

  return load.vehicles.filter(
    (vehicle) =>
      !isVehicleWaived(vehicle) && !isVehicleSigned(load, vehicle.id, phase)
  );
}

/**
 * Mirrors the server's two ways of accounting for a vehicle so the driver can
 * see WHICH car is holding the load and what will release it.
 *
 * `reported` is deliberately not `waived`: a driver reporting a car missing
 * escalates it, and only the office can release the gate. Drawing those as the
 * same state would promise an exit the server will refuse.
 *
 * `locallyReportedVehicleIds` is INJECTED rather than read, which is what keeps
 * this module pure and free of the durable store — the same arrangement
 * `stopAccountability` uses for the vehicles this phone has signed. It defaults
 * to empty, so every caller that has no queue to consult keeps exactly today's
 * answer.
 *
 * The SERVER's exception outranks a local one. Once the report has landed, the
 * row it created is the fact; the outbox intent behind it is merely how it got
 * there, and it will settle on the next drain regardless.
 */
export function vehicleAccountability(
  load: MobileLoad,
  vehicle: MobileVehicle,
  phase: InspectionPhase,
  locallyReportedVehicleIds: ReadonlySet<string> = new Set(),
  /**
   * The noun this device's own copy of a report is saved on — "iPhone" or
   * "device", per `@/lib/platform-copy`'s `platformDeviceName`. INJECTED
   * rather than imported: that module reads `Platform.OS`, and importing it
   * here would drag a native module into the plain node run this file is
   * asserted in. Defaulted, not required, so every caller that does not carry
   * a per-device word — and never reaches this branch — is unaffected.
   */
  deviceName: string = 'device'
): VehicleAccountability {
  const exception = vehicle.exception ?? null;
  if (exception?.waivedAt) {
    return { state: 'waived', reason: exception.waiveReason };
  }
  if (isVehicleSigned(load, vehicle.id, phase)) return { state: 'ready' };
  if (exception) return { state: 'reported', summary: exception.summary };
  if (locallyReportedVehicleIds.has(vehicle.id)) {
    return {
      state: 'reportedLocally',
      summary: `Saved on this ${deviceName} — dispatch has not been told yet`,
    };
  }
  return { state: 'awaiting' };
}

export function nextVehicleAwaitingInspection(
  load: MobileLoad,
  phase: InspectionPhase
): MobileVehicle | null {
  return vehiclesAwaitingInspection(load, phase)[0] ?? null;
}

/**
 * "2 of 3 vehicles" for the driver, so a refusal is never unexplained.
 *
 * `waived` is counted apart from `done` on purpose. A car released by dispatch
 * is accounted for but was never inspected, and rolling it into "inspected"
 * would tell the driver evidence exists that does not.
 */
export function inspectionProgress(
  load: MobileLoad,
  phase: InspectionPhase
): { done: number; total: number; waived: number } {
  const total = load.vehicles.length;
  if (total === 0) return { done: 0, total: 0, waived: 0 };
  const waived = load.vehicles.filter(isVehicleWaived).length;
  return {
    done: total - waived - vehiclesAwaitingInspection(load, phase).length,
    total,
    waived,
  };
}

/** Released by the office. The data calls it a waiver; the driver's screens
 *  call it released, because that is what it means to them. */
export function isVehicleWaived(vehicle: MobileVehicle): boolean {
  return (vehicle.exception?.waivedAt ?? null) !== null;
}

/**
 * Whether this vehicle has any signed evidence at all, either phase.
 *
 * The office uses this to decide whether a reported-missing car still needs
 * releasing. Keying that off the exception's own status would strand the load:
 * dispatch resolving the report — entirely reasonable when the car turns up —
 * would hide the release action while the gate still refused the load. What
 * actually ends the need for a waiver is the driver inspecting the car.
 */
export function vehicleHasEvidence(load: MobileLoad, vehicleId: string): boolean {
  return (
    isVehicleSigned(load, vehicleId, 'Pickup') ||
    isVehicleSigned(load, vehicleId, 'Delivery')
  );
}

/**
 * Whether the SERVER says this vehicle is signed for this phase.
 *
 * Exported for `domain/stop.ts`, which pairs it with what this device knows
 * locally. It reads `load.inspections`, a server projection — so it is the
 * right answer to "is this confirmed" and the wrong answer to "may the driver
 * finish the stop", because a phone in a concrete garage has no fresh copy of
 * it. Never use it alone to gate a driver action.
 */
export function isVehicleSigned(
  load: MobileLoad,
  vehicleId: string,
  phase: InspectionPhase
): boolean {
  const rows = load.inspections ?? (load.inspection ? [load.inspection] : []);
  return rows.some((row) => {
    // A single-vehicle load may predate per-vehicle inspection rows, so an
    // inspection with no vehicleId counts for the only vehicle there is.
    const matches =
      row.vehicleId === vehicleId ||
      (row.vehicleId == null && load.vehicles.length === 1);
    if (!matches) return false;
    return phase === 'Pickup'
      ? row.pickupSignedAt !== null
      : row.deliverySignedAt !== null;
  });
}
