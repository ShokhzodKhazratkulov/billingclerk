import "server-only";
import { bindPtiBeforeLoadingRig, capturePtiOperationPhase } from "@/lib/pti-operation-context";
import { resolveCustomerInspectionPolicy } from "@/lib/external-inspection/policy";
import { getPtiTransitionGate } from "@/lib/pti-policy";

import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import { applyDeliveredPatch, DELIVERED_DELAY_CLEAR } from "@/lib/load-status";
import type { MobileContext } from "@/lib/mobile/context";
import {
  custodyGateLoadSelect,
  custodyGateMessage,
  movementCustodyGate,
  tripLoadCustodyGate,
  type MovementCustodyFailure,
} from "@/lib/mobile/load-custody-gate";
import { lockLoadDriverRowsTx, lockOrdersThenLoadsTx } from "@/lib/p6/load-update-guard";
import type { TripExecutionInput } from "./contract";
import {
  beginTripCommand,
  idempotencyCollision,
  storeTripCommand,
  type TripCommandEffect,
  type TripWriteResult,
} from "./command-store";
import { claimTripVersion, receiptForStatus, staleAfterClaim } from "./write-core";
import type { TripStatus } from "./vocabulary";

const executionInclude = {
  stops: {
    orderBy: [{ sequence: "asc" as const }, { id: "asc" as const }],
    select: {
      id: true,
      status: true,
      actualArrivalAt: true,
      actualDepartureAt: true,
      ptiOperationContext: true,
    },
  },
  movements: {
    where: { removedAt: null },
    select: {
      id: true,
      loadId: true,
      pickupStopId: true,
      deliveryStopId: true,
      vehicleId: true,
      status: true,
    },
  },
  tripLoads: {
    where: { removedAt: null },
    select: {
      loadId: true,
      load: {
        select: {
          ...custodyGateLoadSelect,
          id: true,
          status: true,
          driverId: true,
          paymentTerms: true,
          customer: { select: { cargoInspectionProviderId: true } },
          order: { select: { externalOrderId: true } },
          deliveryDate: true,
          financials: { select: { dueDate: true } },
          codCollection: {
            select: {
              id: true,
              driverId: true,
              collectionStage: true,
              amountCents: true,
              outcome: true,
              tripId: true,
              stopId: true,
              movementId: true,
            },
          },
        },
      },
    },
  },
} satisfies Prisma.TripInclude;

type ExecutionTrip = Prisma.TripGetPayload<{ include: typeof executionInclude }>;
type Movement = ExecutionTrip["movements"][number];

function refused(
  code: Extract<TripWriteResult, { ok: false }>["code"],
  message: string,
  details?: Record<string, unknown>
): TripWriteResult {
  return { ok: false, code, message, ...(details ? { details } : {}) };
}

function targetId(input: TripExecutionInput): string | null {
  if ("stopId" in input) return input.stopId;
  if ("movementId" in input) return input.movementId;
  return null;
}

function intentPayload(input: TripExecutionInput) {
  return {
    expectedVersion: input.expectedVersion,
    command: input.command,
    targetId: targetId(input),
  };
}

function stopReached(stop: ExecutionTrip["stops"][number] | undefined): boolean {
  return Boolean(
    stop && (
      stop.actualArrivalAt || ["Arrived", "Working", "Departed"].includes(stop.status)
    )
  );
}

function finalMovementForLoad(trip: ExecutionTrip, movement: Movement, phase: "Pickup" | "Delivery" = "Delivery"): boolean {
  return trip.movements.every(
    (row) =>
      row.loadId !== movement.loadId ||
      row.id === movement.id ||
      (phase === "Pickup" ? ["PickedUp", "OnDeck", "Delivered"].includes(row.status) : row.status === "Delivered")
  );
}

function custodyRefusal(
  phase: "Pickup" | "Delivery",
  movement: Movement,
  failure: MovementCustodyFailure
): TripWriteResult {
  const fallback = phase === "Pickup"
    ? "Sign the complete pickup inspection for this vehicle before recording pickup."
    : "Sign the complete pickup and delivery inspections for this vehicle before recording delivery.";
  const message = failure.reason === "movement_vehicle_missing"
    ? "This Trip vehicle is no longer active on the load manifest. Dispatch must amend the Trip before work continues."
    : failure.reason === "movement_vehicle_waived"
      ? "This vehicle was waived from the load. Dispatch must amend the Trip instead of recording physical movement."
      : failure.reason === "inspection_scope_mismatch"
        ? "This inspection belongs to different dispatch work. Reopen the inspection from this Trip stop."
        : custodyGateMessage(failure, fallback);
  return refused("trip_custody_blocked", message, {
    phase,
    movementId: movement.id,
    vehicleId: movement.vehicleId,
    reason: failure.reason,
    ...(failure.reason === "inspection_unsigned"
      ? { failedPhase: failure.phase }
      : {}),
    ...(failure.reason === "insufficient_evidence"
      ? { failedPhase: failure.phase, missingAngles: failure.missingAngles }
      : {}),
    ...(failure.reason === "inspection_scope_mismatch"
      ? { failedPhase: failure.phase }
      : {}),
  });
}

function movementEffect(
  input: TripExecutionInput,
  allDelivered: boolean
): TripCommandEffect {
  if (input.command === "acknowledge") return "acknowledged";
  if (input.command === "start") return "started";
  if (input.command === "arrive_stop") return "stop_arrived";
  if (input.command === "depart_stop") return "stop_departed";
  if (input.command === "pickup_movement") return "movement_picked_up";
  return allDelivered ? "all_delivered" : "movement_delivered";
}

async function discoverExecutionLocks(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string,
  input: TripExecutionInput
) {
  const trip = await tx.trip.findFirst({
    where: { id: tripId, orgId },
    select: { driverId: true },
  });
  if (!trip) return null;
  const movement = "movementId" in input
    ? await tx.vehicleMovement.findFirst({
        where: { id: input.movementId, orgId, tripId, removedAt: null },
        select: {
          loadId: true,
          tripLoad: { select: { load: { select: { orderId: true } } } },
        },
      })
    : null;
  await lockLoadDriverRowsTx(tx, orgId, [trip.driverId]);
  const rows = movement
    ? [{ loadId: movement.loadId, orderId: movement.tripLoad.load.orderId }]
    : [];
  await lockOrdersThenLoadsTx(tx, orgId, rows);
  return trip;
}

function validateCommand(
  trip: ExecutionTrip,
  input: TripExecutionInput
): TripWriteResult | null {
  if (input.command === "acknowledge") {
    if (!["Released", "InProgress"].includes(trip.status)) {
      return refused("trip_not_released", "Only a released Trip can be acknowledged.");
    }
    if (trip.driverAcknowledgedAt) {
      return refused("trip_already_acknowledged", "This Trip was already acknowledged.");
    }
    return null;
  }
  if (input.command === "start") {
    return trip.status === "Released"
      ? null
      : refused("trip_not_released", "Only a released Trip can be started.");
  }
  if (input.command === "arrive_stop") {
    if (!["Released", "InProgress"].includes(trip.status)) {
      return refused("trip_not_released", "The Trip must be released before arriving at a stop.");
    }
    const stop = trip.stops.find(({ id }) => id === input.stopId);
    if (!stop) return refused("stop_not_found", "Trip stop not found.");
    if (!["Planned", "EnRoute"].includes(stop.status)) {
      return refused("stop_state_conflict", "This stop cannot be marked arrived from its current state.");
    }
    return null;
  }
  if (input.command === "depart_stop") {
    if (trip.status !== "InProgress") {
      return refused("trip_not_in_progress", "Start the Trip before departing a stop.");
    }
    const stop = trip.stops.find(({ id }) => id === input.stopId);
    if (!stop) return refused("stop_not_found", "Trip stop not found.");
    if (!["Arrived", "Working"].includes(stop.status)) {
      return refused("stop_state_conflict", "Arrive at this stop before marking it departed.");
    }
    return null;
  }

  if (trip.status !== "InProgress") {
    return refused("trip_not_in_progress", "Start the Trip before moving freight.");
  }
  if (!("movementId" in input)) {
    throw new Error("Execution command reached movement validation without a movement id");
  }
  const movement = trip.movements.find(({ id }) => id === input.movementId);
  if (!movement) return refused("movement_not_found", "Trip movement not found.");
  const expected = input.command === "pickup_movement" ? "Planned" : "PickedUp";
  if (movement.status !== expected) {
    return refused(
      "movement_state_conflict",
      `This movement must be ${expected} before ${input.command === "pickup_movement" ? "pickup" : "delivery"}.`
    );
  }
  const stopId = input.command === "pickup_movement"
    ? movement.pickupStopId
    : movement.deliveryStopId;
  if (!stopReached(trip.stops.find(({ id }) => id === stopId))) {
    return refused("stop_state_conflict", "Mark the movement's stop arrived before moving freight.");
  }
  const load = trip.tripLoads.find(({ loadId }) => loadId === movement.loadId)?.load;
  if (!load) return refused("load_not_in_trip", "The movement's load is no longer active on this Trip.");
  if (load.driverId !== trip.driverId) {
    return refused(
      "trip_projection_blocked",
      "The child load assignment no longer matches the released Trip.",
      { loadId: load.id }
    );
  }
  if (input.command === "pickup_movement" && !["Pending", "InTransit"].includes(load.status)) {
    return refused("movement_state_conflict", "The child load is no longer available for pickup.");
  }
  if (input.command === "deliver_movement" && load.status !== "InTransit") {
    return refused("movement_state_conflict", "The child load is not in transit.");
  }
  const phase = input.command === "pickup_movement" ? "Pickup" : "Delivery";
  const movementGate = movementCustodyGate(
    phase,
    {
      tripId: trip.id,
      driverId: trip.driverId!,
      loadId: movement.loadId,
      movementId: movement.id,
      vehicleId: movement.vehicleId,
      pickupStopId: movement.pickupStopId,
      deliveryStopId: movement.deliveryStopId,
    },
    load
  );
  if (movementGate) return custodyRefusal(phase, movement, movementGate);
  if (finalMovementForLoad(trip, movement, phase)) {
    const finalLoadGate = tripLoadCustodyGate(
      phase,
      trip.id,
      trip.driverId!,
      movement.loadId,
      trip.movements
        .filter((row) => row.loadId === movement.loadId)
        .map((row) => ({
          movementId: row.id,
          vehicleId: row.vehicleId,
          pickupStopId: row.pickupStopId,
          deliveryStopId: row.deliveryStopId,
        })),
      movement.id,
      load
    );
    if (finalLoadGate) return custodyRefusal(phase, movement, finalLoadGate);
  }
  return null;
}

function transitionFor(trip: ExecutionTrip, input: TripExecutionInput, now: Date) {
  const movement = "movementId" in input
    ? trip.movements.find(({ id }) => id === input.movementId)
    : undefined;
  const allDelivered = input.command === "deliver_movement" && Boolean(movement) &&
    trip.movements.every((row) => row.id === movement?.id || row.status === "Delivered");
  const status = allDelivered
    ? "AllDelivered"
    : input.command === "start" || (input.command === "arrive_stop" && trip.status === "Released")
      ? "InProgress"
      : trip.status as TripStatus;
  const patch: Prisma.TripUncheckedUpdateManyInput = {
    ...(input.command === "acknowledge" ? { driverAcknowledgedAt: now } : {}),
    ...(status === "InProgress" && trip.status === "Released"
      ? { status, actualStartAt: trip.actualStartAt ?? now }
      : {}),
    ...(allDelivered
      ? { status, allDeliveredAt: now, actualEndAt: now }
      : {}),
  };
  return { movement, allDelivered, status, patch };
}

async function applyCommandWrites(
  tx: Prisma.TransactionClient,
  actor: MobileContext,
  trip: ExecutionTrip,
  input: TripExecutionInput,
  movement: Movement | undefined,
  allDelivered: boolean,
  now: Date
) {
  if (["pickup_movement", "deliver_movement"].includes(input.command)) {
    // Trip execution is the canonical owner of these operational Load writes.
    // The current P6 trigger ignores them, but the GUC keeps that ownership
    // explicit if the compatibility trigger's column set expands later.
    await tx.$queryRaw`SELECT set_config('app.p6_canonical_write', 'on', true)`;
  }
  if (input.command === "arrive_stop") {
    const stop = trip.stops.find(row => row.id === input.stopId);
    const ptiOperationContext = await capturePtiOperationPhase({ ...actor, driverId: trip.driverId }, {
      operation: { kind: "tripStop", id: input.stopId }, phase: "beforeLoading", eventAt: now,
      context: stop?.ptiOperationContext,
    }, tx);
    const updated = await tx.tripStop.updateMany({
      where: { id: input.stopId, orgId: actor.orgId, tripId: trip.id, status: { in: ["Planned", "EnRoute"] } },
      data: { status: "Arrived", actualArrivalAt: now, ptiOperationContext },
    });
    if (updated.count !== 1) throw new Error("Trip stop changed after version claim");
  } else if (input.command === "depart_stop") {
    const updated = await tx.tripStop.updateMany({
      where: { id: input.stopId, orgId: actor.orgId, tripId: trip.id, status: { in: ["Arrived", "Working"] } },
      data: { status: "Departed", actualDepartureAt: now },
    });
    if (updated.count !== 1) throw new Error("Trip stop changed after version claim");
  } else if (input.command === "pickup_movement" && movement) {
    const updated = await tx.vehicleMovement.updateMany({
      where: { id: movement.id, orgId: actor.orgId, tripId: trip.id, removedAt: null, status: "Planned" },
      data: { status: "PickedUp", pickedUpAt: now },
    });
    if (updated.count !== 1) throw new Error("Trip movement changed after version claim");
    await tx.load.updateMany({
      where: { id: movement.loadId, orgId: actor.orgId, driverId: trip.driverId, status: "Pending" },
      data: { status: "InTransit" },
    });
  } else if (input.command === "deliver_movement" && movement) {
    const updated = await tx.vehicleMovement.updateMany({
      where: { id: movement.id, orgId: actor.orgId, tripId: trip.id, removedAt: null, status: "PickedUp" },
      data: { status: "Delivered", deliveredAt: now },
    });
    if (updated.count !== 1) throw new Error("Trip movement changed after version claim");
    const finalAtStop = trip.movements.every(row => row.deliveryStopId !== movement.deliveryStopId || row.id === movement.id || row.status === "Delivered");
    if (finalAtStop) {
      const stop = trip.stops.find(row => row.id === movement.deliveryStopId);
      const ptiOperationContext = await capturePtiOperationPhase({ ...actor, driverId: trip.driverId }, {
        operation: { kind: "tripStop", id: movement.deliveryStopId }, phase: "afterUnloading", eventAt: now,
        context: stop?.ptiOperationContext,
      }, tx);
      await tx.tripStop.update({ where: { id: movement.deliveryStopId }, data: { ptiOperationContext } });
    }
    const finalForLoad = finalMovementForLoad(trip, movement);
    if (finalForLoad) await deliverChildLoad(tx, actor.orgId, trip, movement.loadId, now);
  }

  if (trip.driverId && ["start", "pickup_movement"].includes(input.command)) {
    await tx.driver.updateMany({
      where: { id: trip.driverId, orgId: actor.orgId, status: "Active" },
      data: { availabilityStatus: "OnLoad", availabilityNote: null, availabilityUpdatedAt: now },
    });
  }
  if (allDelivered && trip.driverId) {
    const otherWork = await tx.load.count({
      where: {
        orgId: actor.orgId,
        driverId: trip.driverId,
        // prisma-not-ok: Load.status is required and defaults to "Pending".
        status: { notIn: ["Delivered", "Cancelled"] },
      },
    });
    if (otherWork === 0) {
      await tx.driver.updateMany({
        where: { id: trip.driverId, orgId: actor.orgId, status: "Active", availabilityStatus: "OnLoad" },
        data: { availabilityStatus: "Available", availabilityNote: null, availabilityUpdatedAt: now },
      });
    }
  }
}

async function deliverChildLoad(
  tx: Prisma.TransactionClient,
  orgId: string,
  trip: ExecutionTrip,
  loadId: string,
  now: Date
) {
  const load = trip.tripLoads.find((row) => row.loadId === loadId)?.load;
  if (!load) throw new Error("Trip child load disappeared after version claim");
  const delivered = applyDeliveredPatch(load, load.financials, {
    nextStatus: "Delivered",
    explicitDeliveryDate: null,
    hasIncomingDueDate: false,
  }, now);
  const updated = await tx.load.updateMany({
    where: { id: loadId, orgId, driverId: trip.driverId, status: "InTransit" },
    data: {
      status: "Delivered",
      ...DELIVERED_DELAY_CLEAR,
      ...(delivered.stampDeliveryDate ? { deliveryDate: now } : {}),
    },
  });
  if (updated.count !== 1) throw new Error("Trip child load changed after version claim");
  if (delivered.autoDueDate && load.financials) {
    await tx.financials.update({ where: { loadId }, data: { dueDate: delivered.autoDueDate } });
  }
}

export async function executeTripCommand(
  tx: Prisma.TransactionClient,
  actor: MobileContext,
  tripId: string,
  input: TripExecutionInput
): Promise<TripWriteResult> {
  const discovered = await discoverExecutionLocks(tx, actor.orgId, tripId, input);
  if (!discovered) return refused("trip_not_found", "Trip not found.");
  const command = await beginTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: input.command,
    payload: intentPayload(input),
  });
  if (command.kind === "collision") return idempotencyCollision();
  if (command.kind === "replay") return { ok: true, receipt: command.receipt };

  const trip = await tx.trip.findFirst({
    where: { id: tripId, orgId: actor.orgId },
    include: executionInclude,
  });
  if (!trip) return refused("trip_not_found", "Trip not found.");
  if (trip.version !== input.expectedVersion) return staleAfterClaim(trip.version);
  if (actor.role === "driver" && actor.driverId !== trip.driverId) {
    return refused("trip_driver_mismatch", "This Trip is assigned to another driver.");
  }
  if (!trip.driverId) return refused("driver_not_found", "This Trip has no assigned driver.");
  const now = new Date();
  const targetMovement = "movementId" in input ? trip.movements.find(row => row.id === input.movementId) : undefined;
  const targetLoad = targetMovement ? trip.tripLoads.find(row => row.loadId === targetMovement.loadId)?.load : undefined;
  if (targetLoad) {
    const policy = resolveCustomerInspectionPolicy({
      storedPolicy: targetLoad.cargoInspectionPolicy,
      customerProviderId: targetLoad.customer?.cargoInspectionProviderId ?? null,
      externalReference: targetLoad.order?.externalOrderId ?? null,
      capableClient: input.workflowCapability === "driver-workflow-v2",
      unstarted: targetLoad.status === "Pending" && targetLoad.inspections.length === 0 &&
        trip.movements.filter(row => row.loadId === targetLoad.id).every(row => row.status === "Planned"),
      now,
    });
    if ((policy || targetLoad.paymentMethod === "COP") && input.workflowCapability !== "driver-workflow-v2") {
      return refused("trip_custody_blocked", "Update Haulspan to use this load’s inspection and collection workflow.", { reason: "update_required" });
    }
    if (policy && targetLoad.cargoInspectionPolicy == null) {
      await tx.load.update({ where: { id: targetLoad.id }, data: { cargoInspectionPolicy: policy } });
      targetLoad.cargoInspectionPolicy = policy;
    }
  }
  const validation = validateCommand(trip, input);
  if (validation) return validation;

  if (input.command === "start" || input.command === "pickup_movement" || input.command === "depart_stop") {
    const hasUnloaded = input.command === "depart_stop" && trip.movements.some(row => row.deliveryStopId === input.stopId && row.status === "Delivered");
    const phase = input.command === "pickup_movement" ? "beforeLoading" : hasUnloaded ? "afterUnloading" : "work";
    const stopId = input.command === "depart_stop" ? input.stopId : targetMovement?.pickupStopId;
    if (input.command === "pickup_movement" && stopId) {
      await bindPtiBeforeLoadingRig({ ...actor, driverId: trip.driverId }, { kind: "tripStop", id: stopId }, tx);
    }
    const pti = await getPtiTransitionGate({ ...actor, driverId: trip.driverId }, {
      phase, tripId, ...(stopId ? { operation: { kind: "tripStop", id: stopId } as const } : {}), now,
    }, tx);
    if (!pti.allowed) return refused("trip_custody_blocked", pti.message ?? "Complete the required rig inspection.", { reason: pti.reason, pti });
  }
  const transition = transitionFor(trip, input, now);
  const version = await claimTripVersion(
    tx,
    actor.orgId,
    tripId,
    input.expectedVersion,
    [trip.status as TripStatus],
    transition.patch
  );
  if (version === null) return staleAfterClaim(trip.version);
  await applyCommandWrites(
    tx,
    actor,
    trip,
    input,
    transition.movement,
    transition.allDelivered,
    now
  );

  const effect = movementEffect(input, transition.allDelivered);
  const receipt = receiptForStatus(
    trip,
    version,
    transition.status,
    effect,
    targetId(input) ?? undefined
  );
  await storeTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: input.command,
    actorUserId: actor.userId,
    actorDriverId: actor.role === "driver" ? actor.driverId : null,
    channel: actor.role === "driver" ? "mobile" : "web",
    deviceId: input.deviceId ?? null,
    clientTimestamp: input.clientTimestamp ? new Date(input.clientTimestamp) : null,
    locationLat: input.location?.lat ?? null,
    locationLng: input.location?.lng ?? null,
    expectedVersion: input.expectedVersion,
    payloadHash: command.payloadHash,
    receipt,
  });
  await logActionCritical(actor, {
    action: "trip.execute",
    entityType: "Trip",
    entityId: tripId,
    changes: {
      before: { status: trip.status, version: input.expectedVersion },
      after: { status: transition.status, version, command: input.command, targetId: targetId(input) },
    },
    route: `/api/trips/${tripId}/execute`,
  }, tx);
  return { ok: true, receipt };
}
