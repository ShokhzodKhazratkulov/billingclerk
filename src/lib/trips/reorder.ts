import "server-only";

import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import type { OrgSession } from "@/lib/require-auth";
import type { TripStopReorder } from "./contract";
import { analyzeTripCapacity } from "./capacity";
import {
  beginTripCommand,
  idempotencyCollision,
  storeTripCommand,
  type TripWriteResult,
} from "./command-store";
import { planStopReorder, StopOrderError } from "./stop-order";
import {
  claimPlanningTripVersion,
  isTripWriteFailure,
  readPlanningTrip,
  receiptFor,
  staleAfterClaim,
} from "./write-core";

export async function reorderTripStops(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  input: TripStopReorder
): Promise<TripWriteResult> {
  const command = await beginTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "reorder_stops",
    payload: { expectedVersion: input.expectedVersion, stopIds: input.stopIds },
  });
  if (command.kind === "collision") return idempotencyCollision();
  if (command.kind === "replay") return { ok: true, receipt: command.receipt };

  const trip = await readPlanningTrip(tx, actor.orgId, tripId, input.expectedVersion);
  if (isTripWriteFailure(trip)) return trip;
  const stops = await tx.tripStop.findMany({
    where: { orgId: actor.orgId, tripId },
    select: { id: true, sequence: true },
    orderBy: [{ sequence: "asc" }, { id: "asc" }],
  });
  const movements = await tx.vehicleMovement.findMany({
    where: { orgId: actor.orgId, tripId, removedAt: null },
    select: {
      id: true,
      vehicleId: true,
      pickupStopId: true,
      deliveryStopId: true,
      capacityUnits: true,
      removedAt: true,
    },
  });
  let plan;
  try {
    plan = planStopReorder(stops, input.stopIds);
  } catch (error) {
    if (error instanceof StopOrderError) {
      return { ok: false, code: "invalid_stop_order", message: error.message };
    }
    throw error;
  }
  const prospectiveStops = plan.finalWrites.length > 0
    ? plan.finalWrites.map((write) => ({ id: write.stopId, sequence: write.sequence }))
    : stops;
  const integrity = analyzeTripCapacity(prospectiveStops, movements, null);
  if (integrity.capacityStatus === "invalid") {
    return {
      ok: false,
      code: "invalid_movement_order",
      message: integrity.issues[0]?.message ?? "The requested order breaks the Trip movement plan.",
    };
  }

  const version = await claimPlanningTripVersion(tx, actor.orgId, tripId, input.expectedVersion);
  if (version === null) return staleAfterClaim(trip.version);
  if (plan.changed) {
    const parked = await tx.$executeRaw`
      UPDATE "TripStop"
      SET "sequence" = "sequence" + ${plan.parkOffset}, "updatedAt" = now()
      WHERE "orgId" = ${actor.orgId} AND "tripId" = ${tripId}`;
    if (parked !== stops.length) throw new Error("Trip stop set changed during reorder");
    for (const write of plan.finalWrites) {
      const updated = await tx.tripStop.updateMany({
        where: { id: write.stopId, orgId: actor.orgId, tripId },
        data: { sequence: write.sequence },
      });
      if (updated.count !== 1) throw new Error("Trip stop disappeared during reorder");
    }
  }
  const receipt = receiptFor(trip, version, "stops_reordered");
  await storeTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "reorder_stops",
    actorUserId: actor.userId,
    expectedVersion: input.expectedVersion,
    payloadHash: command.payloadHash,
    receipt,
  });
  await logActionCritical(actor, {
    action: "trip.stops.reorder",
    entityType: "Trip",
    entityId: tripId,
    changes: {
      before: { version: input.expectedVersion },
      after: { version, stopIds: input.stopIds },
    },
    route: `/api/trips/${tripId}/reorder`,
  }, tx);
  return { ok: true, receipt };
}
