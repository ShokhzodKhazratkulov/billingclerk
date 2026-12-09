import "server-only";

import { Prisma } from "@prisma/client";
import { parseExternalInspectionPolicy } from "@/lib/external-inspection/contract";
import { collectionStageForMethod, collectionReportMatchesStage } from "@/lib/collection-method";

import {
  parseInspectionExecutionScope,
  sameInspectionExecutionScope,
  tripInspectionExecutionScope,
} from "@/lib/inspection-execution-scope";
import { PHOTO_ANGLE_LABELS } from "@/lib/inspection-shared";
import {
  assignedVehiclesInspectionGate,
  inspectionEvidenceGate,
  waivedVehicles,
} from "@/lib/mobile/inspection-gate";
import type { WorkflowFailure } from "@/lib/mobile/workflow-server";

/**
 * The custody gates a DRIVER-DRIVEN status flip must clear, in one place.
 *
 * The native app reaches Delivered through the workflow command machine
 * (`workflow-server.ts`), which walks the whole manifest and refuses an
 * unresolved COD. The Telegram Mini App reaches the SAME two transitions
 * through `POST /api/tma/start` and `POST /api/tma/deliver`, and those routes
 * used to gate on a single `take: 1` inspection with no COD check at all — so a
 * driver on a three-car load could deliver it with two cars never inspected,
 * and a COD load could go Delivered with nobody having said what happened to
 * the cash. Two front doors to one state machine, one of them unlocked.
 *
 * This module is the shared lock. It owns no rules of its own beyond composing
 * them in the right order: the manifest walk stays in `inspection-gate.ts` and
 * the COD rule lives here as `codGate`, which `workflow-server.ts` now calls
 * too. Neither surface re-implements either rule, so they cannot drift apart
 * again.
 *
 * `WorkflowFailure` is imported as a TYPE only, so the pair compiles to no
 * runtime cycle — the same arrangement `inspection-gate.ts` already uses.
 */

/**
 * The Prisma selection every custody gate needs, shared so the two surfaces
 * cannot silently read different evidence. Deliberately the SAME filters
 * `workflow-server.ts` uses: void vehicles are not owed a car, voided
 * inspections are not evidence, and an exception releases nothing unless it
 * both names a vehicle and was actually waived.
 */
export const custodyGateLoadSelect = Prisma.validator<Prisma.LoadSelect>()({
  paymentMethod: true,
  cargoInspectionPolicy: true,
  // Presence is the whole question: one row per load, and its existence IS the
  // driver's COD resolution.
  codCollection: {
    select: { id: true, driverId: true, collectionStage: true, tripId: true, stopId: true, movementId: true },
  },
  assignedVehicles: {
    where: { voidedAt: null },
    orderBy: { position: "asc" },
    select: {
      id: true,
      rawVin: true,
      normalizedVin: true,
      vehicleInfo: true,
    },
  },
  inspections: {
    // prisma-not-ok: status is NOT NULL; the filter drops no NULLs.
    where: { status: { not: "Voided" } },
    orderBy: { createdAt: "desc" },
    select: {
      vehicleId: true,
      pickupSignedAt: true,
      deliverySignedAt: true,
      pickupExecutionScope: true,
      deliveryExecutionScope: true,
      photos: { select: { phase: true, angle: true } },
    },
  },
  // Office authorizations to finish this load without a vehicle that is not
  // physically there.
  operationsExceptions: {
    // prisma-not-ok: both columns ARE nullable; dropping their NULLs is the query.
    where: { vehicleId: { not: null }, waivedAt: { not: null } },
    select: { vehicleId: true, vehicleVin: true, vehicleLabel: true },
  },
});

export type CustodyGateLoad = Prisma.LoadGetPayload<{
  select: typeof custodyGateLoadSelect;
}>;

export type MovementCustodyFailure =
  | WorkflowFailure
  | { ok: false; reason: "movement_vehicle_missing" }
  | { ok: false; reason: "movement_vehicle_waived" }
  | {
      ok: false;
      reason: "inspection_scope_mismatch";
      phase: "Pickup" | "Delivery";
    };

export interface TripMovementCustodyScope {
  tripId: string;
  driverId: string;
  loadId: string;
  movementId: string;
  vehicleId: string;
  pickupStopId: string;
  deliveryStopId: string;
}

/**
 * Cash owed at the door is settled before the load is called Delivered.
 *
 * THE COD rule, in one function, because it decides whether money changed
 * hands. `CodCollection.outcome` already carries "none" and "other" with a
 * note, so a driver who could not collect records WHY rather than being
 * silently allowed through: this refuses silence, not failure.
 */
export function codGate(load: {
  driverId?: string | null;
  paymentMethod: string;
  codCollection: {
    id: string;
    driverId?: string | null;
    collectionStage?: string | null;
    tripId?: string | null;
    stopId?: string | null;
    movementId?: string | null;
  } | null;
}, phase: "Pickup" | "Delivery" = "Delivery"): WorkflowFailure | null {
  if (collectionStageForMethod(load.paymentMethod) !== phase) return null;
  if (!load.codCollection) return { ok: false, reason: "cod_unresolved" };
  if ((load.driverId !== undefined && load.codCollection.driverId !== load.driverId) ||
      !collectionReportMatchesStage(load.paymentMethod, load.codCollection, phase)) {
    return { ok: false, reason: "cod_scope_mismatch" };
  }
  return load.codCollection.tripId ||
    load.codCollection.stopId ||
    load.codCollection.movementId
    ? { ok: false, reason: "cod_scope_mismatch" }
    : null;
}

/**
 * Custody proof for one Trip movement.
 *
 * Trip execution moves one VehicleMovement at a time, and different vehicles
 * from the same load may legitimately be collected at different stops. Calling
 * the whole-manifest gate here would require evidence from a future stop before
 * today's vehicle could leave. Instead, require the exact active manifest
 * vehicle and its exact per-vehicle inspection. A waiver is not evidence that a
 * car physically moved; dispatch must amend the Trip rather than record a false
 * pickup or delivery.
 */
export function movementCustodyGate(
  phase: "Pickup" | "Delivery",
  scope: TripMovementCustodyScope,
  load: CustodyGateLoad
): MovementCustodyFailure | null {
  const { vehicleId } = scope;
  const vehicle = load.assignedVehicles.find(({ id }) => id === vehicleId);
  if (!vehicle) return { ok: false, reason: "movement_vehicle_missing" };
  const waivedVehicleIds = waivedVehicles(
    load.assignedVehicles,
    load.operationsExceptions
  );
  if (waivedVehicleIds.has(vehicleId)) {
    return { ok: false, reason: "movement_vehicle_waived" };
  }
  if (parseExternalInspectionPolicy(load.cargoInspectionPolicy)) return null;
  const inspection = load.inspections.find(
    (candidate) => candidate.vehicleId === vehicleId
  );
  const evidence = inspectionEvidenceGate(phase, inspection ?? null);
  if (evidence || !inspection) return evidence;

  const pickupExpected = tripInspectionExecutionScope({
    driverId: scope.driverId,
    loadId: scope.loadId,
    vehicleId,
    tripId: scope.tripId,
    stopId: scope.pickupStopId,
    movementId: scope.movementId,
  });
  const pickupActual = parseInspectionExecutionScope(
    inspection.pickupExecutionScope
  );
  if (
    !pickupActual ||
    !sameInspectionExecutionScope(pickupActual, pickupExpected)
  ) {
    return {
      ok: false,
      reason: "inspection_scope_mismatch",
      phase: "Pickup",
    };
  }
  if (phase === "Pickup") return null;

  const deliveryExpected = tripInspectionExecutionScope({
    driverId: scope.driverId,
    loadId: scope.loadId,
    vehicleId,
    tripId: scope.tripId,
    stopId: scope.deliveryStopId,
    movementId: scope.movementId,
  });
  const deliveryActual = parseInspectionExecutionScope(
    inspection.deliveryExecutionScope
  );
  return deliveryActual &&
    sameInspectionExecutionScope(deliveryActual, deliveryExpected)
    ? null
    : {
        ok: false,
        reason: "inspection_scope_mismatch",
        phase: "Delivery",
      };
}

/**
 * Final-load Trip gate: every non-waived manifest vehicle must have evidence
 * signed for its own exact active movement. This is intentionally separate
 * from the Direct/TMA manifest gate, whose historical evidence has no Trip
 * identity and must never authorize a Trip-owned custody transition.
 */
export function tripLoadCustodyGate(
  phase: "Pickup" | "Delivery",
  tripId: string,
  driverId: string,
  loadId: string,
  movements: readonly Omit<TripMovementCustodyScope, "tripId" | "driverId" | "loadId">[],
  codMovementId: string,
  load: CustodyGateLoad
): MovementCustodyFailure | null {
  const waivedVehicleIds = waivedVehicles(
    load.assignedVehicles,
    load.operationsExceptions
  );
  const owed = load.assignedVehicles.filter(
    ({ id }) => !waivedVehicleIds.has(id)
  );
  if (owed.length === 0) {
    return { ok: false, reason: "all_vehicles_waived" };
  }
  for (const vehicle of owed) {
    const movement = movements.find(({ vehicleId }) => vehicleId === vehicle.id);
    if (!movement) return { ok: false, reason: "movement_vehicle_missing" };
    const gate = movementCustodyGate(
      phase,
      { ...movement, tripId, driverId, loadId },
      load
    );
    if (gate) return gate;
  }
  if (collectionStageForMethod(load.paymentMethod) !== phase) return null;
  if (!load.codCollection) return { ok: false, reason: "cod_unresolved" };
  const codMovement = movements.find(
    ({ movementId }) => movementId === codMovementId
  );
  return codMovement &&
    collectionReportMatchesStage(load.paymentMethod, load.codCollection, phase) &&
    load.codCollection.driverId === driverId &&
    load.codCollection.tripId === tripId &&
    load.codCollection.stopId === (phase === "Pickup" ? codMovement.pickupStopId : codMovement.deliveryStopId) &&
    load.codCollection.movementId === codMovement.movementId
    ? null
    : { ok: false, reason: "cod_scope_mismatch" };
}

/**
 * Every gate a driver-driven transition into `phase` must clear.
 *
 * Pickup covers leaving the yard (Pending → InTransit). Delivery covers
 * arriving (InTransit → Delivered) and is strictly stricter: the shared walk
 * already requires the pickup signature before it looks at delivery, and the
 * cash question only exists at the door.
 */
export function loadCustodyGate(
  phase: "Pickup" | "Delivery",
  load: CustodyGateLoad
): WorkflowFailure | null {
  if (parseExternalInspectionPolicy(load.cargoInspectionPolicy) || load.paymentMethod === "COP") return { ok: false, reason: "update_required" };
  const waivedVehicleIds = waivedVehicles(
    load.assignedVehicles,
    load.operationsExceptions
  );
  const gate = assignedVehiclesInspectionGate(
    phase,
    load.assignedVehicles,
    load.inspections,
    // The Mini App carries no LoadWorkflow-selected vehicle. Passing null keeps
    // the legacy fallbacks reading the newest inspection, which is exactly what
    // these routes did before the manifest walk existed.
    null,
    waivedVehicleIds
  );
  if (gate) return gate;
  return codGate(load, phase);
}

/**
 * What the driver is told, for a surface whose only error channel is a toast.
 *
 * `tmaJson` turns any non-2xx `{error}` body into an Error message and the Mini
 * App toasts it, so a refusal reaches the driver as one sentence with no client
 * change required. The two pre-existing sentences are preserved VERBATIM — a
 * gate getting stricter is no reason to churn copy a driver already knows.
 */
export function custodyGateMessage(
  failure: WorkflowFailure,
  fallbackMessage: string
): string {
  switch (failure.reason) {
    case "update_required":
      return "Open this load in the current Haulspan app to use its inspection and collection workflow.";
    case "insufficient_evidence": {
      const labels = failure.missingAngles
        .map((angle) => PHOTO_ANGLE_LABELS[angle])
        .join(", ");
      return `The ${failure.phase.toLowerCase()} inspection is missing required photos: ${labels}.`;
    }
    case "all_vehicles_waived":
      return "Every vehicle on this load has been waived, so there is nothing to pick up or deliver. Dispatch has to cancel or reassign it.";
    case "cod_unresolved":
      return "Record the collection outcome for this stop, including if you could not collect.";
    case "cod_scope_mismatch":
      return "This collection report belongs to a different stop or dispatch assignment. Reopen collection from the current stop.";
    default:
      return fallbackMessage;
  }
}
