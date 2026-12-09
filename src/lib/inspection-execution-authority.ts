import "server-only";

import type { Prisma } from "@prisma/client";

import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import {
  parseInspectionExecutionScope,
  sameInspectionExecutionScope,
  type InspectionExecutionScope,
} from "@/lib/inspection-execution-scope";
import type { InspectionPhase } from "@/lib/inspection-shared";
import { NATIVE_TRIP_WORKSPACE_STATUSES } from "@/lib/mobile/active-work";
import {
  lockLoadDriverRowsTx,
  lockOrdersThenLoadsTx,
} from "@/lib/p6/load-update-guard";
import { requireTripWritesEnabledTx } from "@/lib/trips/settings";

export type InspectionExecutionAuthorityResult =
  | { ok: true; replayed: boolean }
  | {
      ok: false;
      reason:
        | "scope_identity_changed"
        | "driver_assignment_changed"
        | "execution_owner_changed"
        | "trip_scope_changed"
        | "trip_stop_changed"
        | "trip_movement_changed"
        | "idempotency_collision";
    };

export interface InspectionExecutionIdentity {
  id: string;
  loadId: string;
  orderId: string | null;
  vehicleId: string | null;
}

/**
 * Reauthorize a token's server-minted execution scope in the SAME transaction
 * that records the signature.
 *
 * Lock order mirrors Trip execution and assignment: Driver -> Order -> Load ->
 * Trip advisory. A token is a credential, not a frozen permission. Any owner,
 * driver, membership, stop or movement drift after mint therefore fails closed.
 */
export async function authorizeInspectionExecutionScope(
  tx: Prisma.TransactionClient,
  orgId: string,
  inspectionIdentity: InspectionExecutionIdentity,
  phase: InspectionPhase,
  scope: InspectionExecutionScope,
  clientMutationId: string | null
): Promise<InspectionExecutionAuthorityResult> {
  if (
    inspectionIdentity.loadId !== scope.loadId ||
    inspectionIdentity.vehicleId !== scope.vehicleId
  ) {
    return { ok: false, reason: "scope_identity_changed" };
  }

  // Exact lost-ACK replay is recognition of an effect already committed, not
  // a new grant. Read it before mutable rollout/ownership locks so disabling
  // Trips or removing/reassigning the work after commit cannot turn a
  // byte-identical retry into a false failure. A colliding stored scope remains
  // terminal; only the exact mutation + signed phase + scope is replayable.
  if (clientMutationId) {
    const committed = await tx.loadInspection.findFirst({
      where: { id: inspectionIdentity.id, orgId },
      select: {
        loadId: true,
        orderId: true,
        vehicleId: true,
        status: true,
        pickupClientMutationId: true,
        deliveryClientMutationId: true,
        pickupExecutionScope: true,
        deliveryExecutionScope: true,
      },
    });
    if (
      committed &&
      committed.loadId === scope.loadId &&
      committed.orderId === inspectionIdentity.orderId &&
      committed.vehicleId === scope.vehicleId
    ) {
      const recordedMutationId =
        phase === "Pickup"
          ? committed.pickupClientMutationId
          : committed.deliveryClientMutationId;
      const signed =
        phase === "Pickup"
          ? ["PickupSigned", "Completed"].includes(committed.status)
          : committed.status === "Completed";
      if (recordedMutationId === clientMutationId && signed) {
        const recordedScope = parseInspectionExecutionScope(
          phase === "Pickup"
            ? committed.pickupExecutionScope
            : committed.deliveryExecutionScope
        );
        return recordedScope && sameInspectionExecutionScope(recordedScope, scope)
          ? { ok: true, replayed: true }
          : { ok: false, reason: "idempotency_collision" };
      }
    }
  }

  if (scope.kind === "Trip") {
    await requireTripWritesEnabledTx(tx, orgId);
  }
  await lockLoadDriverRowsTx(tx, orgId, [scope.driverId]);
  await lockOrdersThenLoadsTx(tx, orgId, [
    { loadId: scope.loadId, orderId: inspectionIdentity.orderId },
  ]);
  if (scope.kind === "Trip") {
    await takeAdvisoryXactLock(tx, `${orgId}:trip:${scope.tripId}`);
  }

  const inspection = await tx.loadInspection.findFirst({
    where: { id: inspectionIdentity.id, orgId },
    select: {
      loadId: true,
      orderId: true,
      vehicleId: true,
      status: true,
      pickupClientMutationId: true,
      deliveryClientMutationId: true,
      pickupExecutionScope: true,
      deliveryExecutionScope: true,
    },
  });
  if (!inspection) {
    return { ok: false, reason: "scope_identity_changed" };
  }
  const load = await tx.load.findFirst({
    where: { id: scope.loadId, orgId },
    select: {
      orderId: true,
      driverId: true,
      status: true,
      driverWorkflow: { select: { state: true } },
      assignedVehicles: {
        where: { voidedAt: null },
        select: { id: true },
      },
      tripLoads: {
        where: {
          removedAt: null,
          // WORKSPACE, intentionally — not the ownership set. This resolves
          // WHICH trip the driver is executing on, to route the read; the
          // authorization decision is made below on the resolved rows. A
          // Completed trip is no longer a workspace (D-2026-0908-33 review).
          trip: { status: { in: [...NATIVE_TRIP_WORKSPACE_STATUSES] } },
        },
        select: { tripId: true },
        take: 1,
      },
    },
  });
  if (
    !inspection ||
    !load ||
    inspection.loadId !== scope.loadId ||
    inspection.vehicleId !== scope.vehicleId ||
    inspection.orderId !== inspectionIdentity.orderId ||
    load.orderId !== inspectionIdentity.orderId ||
    !load.assignedVehicles.some(({ id }) => id === scope.vehicleId)
  ) {
    return { ok: false, reason: "scope_identity_changed" };
  }
  if (load.driverId !== scope.driverId) {
    return { ok: false, reason: "driver_assignment_changed" };
  }

  if (scope.kind === "Direct") {
    if (load.tripLoads.length > 0) {
      return { ok: false, reason: "execution_owner_changed" };
    }
    const requiredState = phase === "Pickup" ? "VinVerified" : "DeliveryArrived";
    const loadStateMatches =
      phase === "Pickup"
        ? ["Pending", "InTransit"].includes(load.status)
        : load.status === "InTransit";
    return load.driverWorkflow?.state === requiredState && loadStateMatches
      ? { ok: true, replayed: false }
      : { ok: false, reason: "execution_owner_changed" };
  }

  const movement = await tx.vehicleMovement.findFirst({
    where: {
      id: scope.movementId,
      orgId,
      tripId: scope.tripId,
      loadId: scope.loadId,
      vehicleId: scope.vehicleId,
      removedAt: null,
    },
    select: {
      status: true,
      pickupStopId: true,
      deliveryStopId: true,
      trip: { select: { driverId: true, status: true } },
      tripLoad: { select: { tripId: true, removedAt: true } },
      pickupStop: { select: { status: true } },
      deliveryStop: { select: { status: true } },
    },
  });
  if (
    !movement ||
    movement.tripLoad.removedAt ||
    movement.tripLoad.tripId !== scope.tripId ||
    movement.trip.driverId !== scope.driverId ||
    movement.trip.status !== "InProgress"
  ) {
    return { ok: false, reason: "trip_scope_changed" };
  }
  const pickup = phase === "Pickup";
  const stopId = pickup ? movement.pickupStopId : movement.deliveryStopId;
  if (stopId !== scope.stopId) {
    return { ok: false, reason: "trip_scope_changed" };
  }
  const stop = pickup ? movement.pickupStop : movement.deliveryStop;
  if (!["Arrived", "Working"].includes(stop.status)) {
    return { ok: false, reason: "trip_stop_changed" };
  }
  const expectedMovementStatus = pickup ? "Planned" : "PickedUp";
  const loadStateMatches = pickup
    ? ["Pending", "InTransit"].includes(load.status)
    : load.status === "InTransit";
  return movement.status === expectedMovementStatus && loadStateMatches
    ? { ok: true, replayed: false }
    : { ok: false, reason: "trip_movement_changed" };
}
