import "server-only";

import { missingRequiredPhotoAngles } from "@/lib/inspection-shared";
import type { WorkflowFailure } from "@/lib/mobile/workflow-server";
import { normalizeVin } from "@/lib/p6/vehicle-contract";

/**
 * Whether a load's assigned vehicles have cleared a custody phase.
 *
 * Extracted from `workflow-server.ts` unchanged: that file was one line under
 * the repository's size limit and this is the half that keeps growing.
 * `WorkflowFailure` is imported as a TYPE, so the pair compiles to no runtime
 * cycle.
 */

interface GateInspection {
  vehicleId: string | null;
  pickupSignedAt: Date | null;
  deliverySignedAt: Date | null;
  photos: Array<{ phase: string; angle: string | null }>;
}

/**
 * Which assigned vehicles a release actually covers.
 *
 * A `Vehicle` row is mutable: `p6/vehicle-writer.ts` rewrites `rawVin` and
 * `vehicleInfo` IN PLACE when the office corrects a manifest, keeping the same
 * id. A release that followed the id alone would follow the row to whatever car
 * it later described — handing a custody exemption to a vehicle nobody decided
 * anything about. So the release also carries the identity it was granted for,
 * and stops applying the moment that identity moves. Drift fails CLOSED: the
 * load blocks, and dispatch decides again with the car in front of them.
 */
export function waivedVehicles(
  assignedVehicles: readonly {
    id: string;
    rawVin: string | null;
    normalizedVin: string | null;
    vehicleInfo: string | null;
  }[],
  waivers: readonly {
    vehicleId: string | null;
    vehicleVin: string | null;
    vehicleLabel: string | null;
  }[]
): ReadonlySet<string> {
  const covered = new Set<string>();
  for (const vehicle of assignedVehicles) {
    const vin = vehicle.normalizedVin ?? normalizeVin(vehicle.rawVin);
    const matched = waivers.some(
      (waiver) =>
        waiver.vehicleId === vehicle.id &&
        waiver.vehicleVin === vin &&
        waiver.vehicleLabel === vehicle.vehicleInfo
    );
    if (matched) covered.add(vehicle.id);
  }
  return covered;
}

export function activeInspection<T extends { vehicleId: string | null }>(
  inspections: readonly T[],
  vehicleId: string | null
): T | null {
  if (vehicleId) {
    return inspections.find((inspection) => inspection.vehicleId === vehicleId) ?? null;
  }
  return inspections[0] ?? null;
}

/**
 * Every assigned vehicle must be ACCOUNTED FOR before the load advances.
 *
 * A confirm-*-inspection command advances the WHOLE load, but the gate used to
 * read only the workflow's currently selected vehicle. On a multi-vehicle
 * assignment that let one inspected car carry the entire manifest past pickup
 * or delivery, leaving the rest with no evidence.
 *
 * A vehicle is accounted for in one of two ways: it has evidence for the phase,
 * or the office has waived it because it is not physically there. The waiver is
 * the only other exit and it is office-only — a driver reports a missing car
 * but never releases the gate themselves. Without it the load was unfinishable
 * by anyone, since dispatch cannot remove a vehicle from a load that already
 * carries an inspection (`hasProtectedEvidence` in p6/vehicle-writer.ts).
 *
 * Reuses the existing failure vocabulary so clients need no new handling: the
 * first unaccounted vehicle reports inspection_missing / inspection_unsigned /
 * missing required angles exactly as a single-vehicle load would.
 */
export function assignedVehiclesInspectionGate<I extends GateInspection>(
  phase: "Pickup" | "Delivery",
  assignedVehicles: readonly { id: string }[],
  inspections: readonly I[],
  activeVehicleId: string | null,
  waivedVehicleIds: ReadonlySet<string>
): WorkflowFailure | null {
  // Legacy single-VIN loads carry no assignedVehicles rows; keep their
  // existing single-inspection behaviour rather than inventing a manifest.
  if (assignedVehicles.length === 0) {
    return inspectionEvidenceGate(
      phase,
      activeInspection(inspections, activeVehicleId)
    );
  }

  const owed = assignedVehicles.filter(
    (vehicle) => !waivedVehicleIds.has(vehicle.id)
  );
  // Every car waived means there is no freight left on this load. Completing a
  // custody phase over nothing would be a false record, so this refuses and
  // names the office action instead of quietly succeeding.
  if (owed.length === 0) return { ok: false, reason: "all_vehicles_waived" };

  for (const vehicle of owed) {
    const matched =
      inspections.find((inspection) => inspection.vehicleId === vehicle.id) ??
      // A single-vehicle assignment may predate per-vehicle inspection rows.
      (assignedVehicles.length === 1
        ? activeInspection(inspections, activeVehicleId)
        : null);
    const failure = inspectionEvidenceGate(phase, matched);
    if (failure) return failure;
  }
  return null;
}

/**
 * What a freshly-seeded workflow may treat as "pickup already signed".
 *
 * When no LoadWorkflow row exists yet the state is inferred from the newest
 * inspection — but that inspection covers ONE vehicle. On a multi-vehicle
 * assignment, trusting it would seed PickupInspected and let start-transit move
 * the whole manifest with no evidence for the rest, routing around
 * assignedVehiclesInspectionGate entirely. So a multi-vehicle load may only
 * seed past pickup when EVERY assigned vehicle would clear the pickup gate.
 *
 * Single-vehicle and legacy loads keep the old inference: a driver already in
 * the field must never be stranded mid-load by a stricter rule landing under
 * them.
 */
export function seedPickupSignedAt<I extends GateInspection>(
  assignedVehicles: readonly { id: string }[],
  inspections: readonly I[],
  waivedVehicleIds: ReadonlySet<string>
): Date | null {
  const newest = inspections[0]?.pickupSignedAt ?? null;
  if (assignedVehicles.length <= 1) return newest;
  return assignedVehiclesInspectionGate(
    "Pickup",
    assignedVehicles,
    inspections,
    null,
    waivedVehicleIds
  )
    ? null
    : newest;
}

/**
 * Evidence gate for one explicitly selected vehicle inspection.
 *
 * Exported for Trip movement execution, whose write grain is one vehicle. A
 * whole-manifest gate at that boundary would deadlock split-stop freight by
 * requiring a future stop's vehicle before the current vehicle may move.
 */
export function inspectionEvidenceGate(
  phase: "Pickup" | "Delivery",
  inspection: {
    pickupSignedAt: Date | null;
    deliverySignedAt: Date | null;
    photos: Array<{ phase: string; angle: string | null }>;
  } | null
): WorkflowFailure | null {
  if (!inspection) return { ok: false, reason: "inspection_missing" };
  if (phase === "Delivery" && !inspection.pickupSignedAt) {
    return { ok: false, reason: "inspection_unsigned", phase: "Pickup" };
  }
  const signedAt =
    phase === "Pickup" ? inspection.pickupSignedAt : inspection.deliverySignedAt;
  if (!signedAt) return { ok: false, reason: "inspection_unsigned", phase };
  const missingAngles = missingRequiredPhotoAngles(
    inspection.photos
      .filter((photo) => photo.phase === phase)
      .map((photo) => photo.angle)
  );
  return missingAngles.length > 0
    ? {
        ok: false,
        reason: "insufficient_evidence",
        phase,
        missingAngles,
      }
    : null;
}
