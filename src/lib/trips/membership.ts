import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import { lockOrderThenLoadTx } from "@/lib/p6/load-update-guard";
import type { OrgSession } from "@/lib/require-auth";
import { analyzeTripCapacity } from "./capacity";
import type { TripLoadMutation } from "./contract";
import { tripCompensationMembershipFailure } from "./compensation-guard";
import {
  beginTripCommand,
  idempotencyCollision,
  storeTripCommand,
  type TripWriteResult,
} from "./command-store";
import { commitTripMembership } from "./membership-write";
import { takeLoadOwnerLock } from "./ownership";
import { planTripMembershipAppend } from "./membership-plan";
import { settledLoadFailure } from "./settlement-guard";
import {
  claimPlanningTripVersion,
  isTripWriteFailure,
  readPlanningTrip,
  receiptFor,
  staleAfterClaim,
} from "./write-core";

export async function addLoadToTrip(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  input: TripLoadMutation
): Promise<TripWriteResult> {
  // Cross-table ownership is stronger than command ordering: direct dispatch
  // knows only the load key, so membership must acquire that same key first.
  await takeLoadOwnerLock(tx, actor.orgId, input.loadId);
  const command = await beginTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "add_load",
    payload: { expectedVersion: input.expectedVersion, loadId: input.loadId },
  });
  if (command.kind === "collision") return idempotencyCollision();
  if (command.kind === "replay") return { ok: true, receipt: command.receipt };

  const trip = await readPlanningTrip(tx, actor.orgId, tripId, input.expectedVersion);
  if (isTripWriteFailure(trip)) return trip;
  const discovered = await tx.load.findFirst({
    where: { id: input.loadId, orgId: actor.orgId },
    select: { id: true, orderId: true },
  });
  if (!discovered) return { ok: false, code: "load_not_found", message: "Load not found." };
  await lockOrderThenLoadTx(tx, actor.orgId, discovered.id, discovered.orderId);
  const [load, existingStops, existingMovements, trailer] = await Promise.all([
    tx.load.findFirst({
      where: { id: input.loadId, orgId: actor.orgId },
      select: {
        id: true,
        driverId: true,
        orderId: true,
        origin: true,
        originAddress: true,
        originType: true,
        originLat: true,
        originLng: true,
        destination: true,
        destinationAddress: true,
        destinationType: true,
        destLat: true,
        destLng: true,
        settledOnSettlementId: true,
        driverWorkflow: { select: { state: true } },
        tripLoads: {
          where: { removedAt: null },
          take: 1,
          select: { tripId: true },
        },
        assignedVehicles: {
          where: { voidedAt: null },
          orderBy: [{ position: "asc" }, { id: "asc" }],
          select: {
            id: true,
            movements: {
              where: { removedAt: null },
              take: 1,
              select: { id: true },
            },
          },
        },
      },
    }),
    tx.tripStop.findMany({
      where: { orgId: actor.orgId, tripId },
      orderBy: [{ sequence: "asc" }, { id: "asc" }],
      select: { id: true, sequence: true },
    }),
    tx.vehicleMovement.findMany({
      where: { orgId: actor.orgId, tripId, removedAt: null },
      select: {
        id: true,
        vehicleId: true,
        pickupStopId: true,
        deliveryStopId: true,
        capacityUnits: true,
        removedAt: true,
      },
    }),
    trip.trailerId
      ? tx.trailer.findFirst({
          where: { id: trip.trailerId, orgId: actor.orgId },
          select: { nominalVehicleCapacity: true },
        })
      : Promise.resolve(null),
  ]);
  if (!load) return { ok: false, code: "load_not_found", message: "Load not found." };
  const owner = load.tripLoads[0];
  if (owner?.tripId === tripId) {
    return { ok: false, code: "load_already_in_trip", message: "This load is already on this Trip." };
  }
  if (owner) {
    return { ok: false, code: "load_in_another_trip", message: "This load already belongs to another Trip." };
  }
  const loadWithActiveMovement = load.assignedVehicles.some(({ movements }) => movements.length > 0);
  if (loadWithActiveMovement) {
    return { ok: false, code: "load_in_another_trip", message: "A vehicle on this load already belongs to another Trip." };
  }
  if (load.assignedVehicles.length === 0) {
    return {
      ok: false,
      code: "vehicle_identity_missing",
      message: "Add the load's Vehicle record before adding it to a Trip.",
    };
  }
  let append: ReturnType<typeof planTripMembershipAppend>;
  try {
    append = planTripMembershipAppend(
      existingStops.map(({ sequence }) => sequence),
      {
        ...load,
        vehicles: load.assignedVehicles.map(({ id }) => ({ id })),
      }
    );
  } catch {
    return {
      ok: false,
      code: "invalid_stop_order",
      message: "This load cannot produce a complete pickup and delivery plan. Correct its route first.",
    };
  }
  const stopIdByKey = {
    pickup: randomUUID(),
    delivery: randomUUID(),
  } as const;
  const capacity = analyzeTripCapacity(
    [
      ...existingStops,
      ...append.stops.map((stop) => ({
        id: stopIdByKey[stop.key],
        sequence: stop.sequence,
      })),
    ],
    [
      ...existingMovements,
      ...append.movements.map((movement, index) => ({
        id: `planned-membership:${index + 1}`,
        vehicleId: movement.vehicleId,
        pickupStopId: stopIdByKey[movement.pickupStopKey],
        deliveryStopId: stopIdByKey[movement.deliveryStopKey],
        capacityUnits: movement.capacityUnits,
        removedAt: null,
      })),
    ],
    trailer?.nominalVehicleCapacity ?? null
  );
  if (capacity.capacityStatus === "invalid" || capacity.capacityStatus === "exceeded") {
    return {
      ok: false,
      code: "invalid_movement_order",
      message: capacity.issues[0]?.message ?? "This load does not fit the current Trip plan.",
    };
  }
  const compensationFailure = await tripCompensationMembershipFailure(
    tx,
    actor.orgId,
    input.loadId
  );
  if (compensationFailure) return compensationFailure;
  if (load.driverId) {
    return {
      ok: false,
      code: "load_directly_dispatched",
      message: "Unassign the load's direct driver before adding it to a Trip.",
    };
  }
  if (load.driverWorkflow && load.driverWorkflow.state !== "Assigned") {
    return {
      ok: false,
      code: "direct_workflow_started",
      message: "This load's direct driver workflow has already started.",
    };
  }
  const settlementFailure = await settledLoadFailure(
    tx,
    actor.orgId,
    input.loadId,
    load.settledOnSettlementId
  );
  if (settlementFailure) return settlementFailure;

  return commitTripMembership(tx, actor, {
    trip,
    tripId,
    loadId: input.loadId,
    requestId: input.requestId,
    expectedVersion: input.expectedVersion,
    command: "add_load",
    payloadHash: command.payloadHash,
    newStops: append.stops.map((stop) => ({
      id: stopIdByKey[stop.key],
      sequence: stop.sequence,
      locationType: stop.locationType,
      purpose: stop.purpose,
      name: stop.name,
      address: stop.address,
      latitude: stop.latitude,
      longitude: stop.longitude,
    })),
    movements: append.movements.map((movement) => ({
      vehicleId: movement.vehicleId,
      pickupStopId: stopIdByKey[movement.pickupStopKey],
      deliveryStopId: stopIdByKey[movement.deliveryStopKey],
      capacityUnits: movement.capacityUnits,
    })),
    auditRoute: `/api/trips/${tripId}/loads`,
  });
}

export async function removeLoadFromTrip(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  input: TripLoadMutation
): Promise<TripWriteResult> {
  await takeLoadOwnerLock(tx, actor.orgId, input.loadId);
  const command = await beginTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "remove_load",
    payload: {
      expectedVersion: input.expectedVersion,
      loadId: input.loadId,
      reason: input.reason ?? null,
    },
  });
  if (command.kind === "collision") return idempotencyCollision();
  if (command.kind === "replay") return { ok: true, receipt: command.receipt };

  const trip = await readPlanningTrip(tx, actor.orgId, tripId, input.expectedVersion);
  if (isTripWriteFailure(trip)) return trip;
  const load = await tx.load.findFirst({
    where: { id: input.loadId, orgId: actor.orgId },
    select: { id: true, settledOnSettlementId: true },
  });
  if (!load) return { ok: false, code: "load_not_found", message: "Load not found." };
  const membership = await tx.tripLoad.findFirst({
    where: { orgId: actor.orgId, tripId, loadId: input.loadId, removedAt: null },
    select: { id: true },
  });
  if (!membership) {
    return { ok: false, code: "load_not_in_trip", message: "This load is not active on this Trip." };
  }
  const compensationFailure = await tripCompensationMembershipFailure(
    tx,
    actor.orgId,
    input.loadId,
    tripId
  );
  if (compensationFailure) return compensationFailure;
  const settlementFailure = await settledLoadFailure(
    tx,
    actor.orgId,
    input.loadId,
    load.settledOnSettlementId
  );
  if (settlementFailure) return settlementFailure;

  const version = await claimPlanningTripVersion(tx, actor.orgId, tripId, input.expectedVersion);
  if (version === null) return staleAfterClaim(trip.version);
  const removedAt = new Date();
  const activeMovements = await tx.vehicleMovement.findMany({
    where: { orgId: actor.orgId, tripLoadId: membership.id, removedAt: null },
    select: { pickupStopId: true, deliveryStopId: true },
  });
  const touchedStopIds = [...new Set(activeMovements.flatMap((movement) => [
    movement.pickupStopId,
    movement.deliveryStopId,
  ]))];
  await tx.vehicleMovement.updateMany({
    where: { orgId: actor.orgId, tripLoadId: membership.id, removedAt: null },
    data: { removedAt, status: "Removed" },
  });
  await tx.tripLoad.updateMany({
    where: { id: membership.id, orgId: actor.orgId, removedAt: null },
    data: {
      removedAt,
      removedByUserId: actor.userId,
      removalReason: input.reason ?? null,
    },
  });
  if (touchedStopIds.length > 0) {
    const stillUsed = await tx.vehicleMovement.findMany({
      where: {
        orgId: actor.orgId,
        tripId,
        removedAt: null,
        OR: [
          { pickupStopId: { in: touchedStopIds } },
          { deliveryStopId: { in: touchedStopIds } },
        ],
      },
      select: { pickupStopId: true, deliveryStopId: true },
    });
    const retained = new Set(stillUsed.flatMap((movement) => [
      movement.pickupStopId,
      movement.deliveryStopId,
    ]));
    const unusedStopIds = touchedStopIds.filter((stopId) => !retained.has(stopId));
    if (unusedStopIds.length > 0) {
      await tx.tripStop.updateMany({
        where: { orgId: actor.orgId, tripId, id: { in: unusedStopIds }, status: "Planned" },
        data: { status: "Cancelled" },
      });
    }
  }
  const receipt = receiptFor(trip, version, "load_removed", membership.id);
  await storeTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "remove_load",
    actorUserId: actor.userId,
    expectedVersion: input.expectedVersion,
    payloadHash: command.payloadHash,
    receipt,
  });
  await logActionCritical(actor, {
    action: "trip.load.remove",
    entityType: "Trip",
    entityId: tripId,
    changes: {
      before: { version: input.expectedVersion, loadId: input.loadId },
      after: { version, membershipId: membership.id, reason: input.reason ?? null },
    },
    route: `/api/trips/${tripId}/loads`,
  }, tx);
  return { ok: true, receipt };
}
