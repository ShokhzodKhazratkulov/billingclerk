import "server-only";

import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import type { TripPlanNotification } from "@/lib/mobile/operations-notifications";
import type { OrgSession } from "@/lib/require-auth";
import type { TripAmendInput } from "./contract";
import {
  beginTripCommand,
  idempotencyCollision,
  storeTripCommand,
  type TripWriteResult,
} from "./command-store";
import { analyzeTripCapacity } from "./capacity";
import { CLEARED_CAPACITY_OVERRIDE } from "./capacity-override";
import { planStopReorder, StopOrderError } from "./stop-order";
import {
  checkTripVersion,
  claimTripVersion,
  readTripCommandRow,
  receiptForStatus,
  staleAfterClaim,
} from "./write-core";

export interface AmendTripServiceResult {
  write: TripWriteResult;
  notification: TripPlanNotification | null;
}

function failure(write: TripWriteResult): AmendTripServiceResult {
  return { write, notification: null };
}

export async function amendTrip(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  input: TripAmendInput
): Promise<AmendTripServiceResult> {
  const command = await beginTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "amend",
    payload: input,
  });
  if (command.kind === "collision") return failure(idempotencyCollision());
  if (command.kind === "replay") {
    return failure({ ok: true, receipt: command.receipt });
  }

  const trip = await readTripCommandRow(tx, actor.orgId, tripId);
  const versionFailure = checkTripVersion(trip, input.expectedVersion);
  if (versionFailure) return failure(versionFailure);
  if (!trip) throw new Error("Trip version check returned no row without a failure");

  if (input.action === "reopen_planning") {
    if (trip.status !== "Ready") {
      return failure({
        ok: false,
        code: "trip_not_amendable",
        message: "Only a Ready Trip can be reopened for planning.",
      });
    }
    // Reopening planning retires the plan the capacity override approved, so the
    // override retires with it. Re-marking ready must ask for it again.
    const version = await claimTripVersion(
      tx,
      actor.orgId,
      tripId,
      input.expectedVersion,
      ["Ready"],
      { status: "Planning", ...CLEARED_CAPACITY_OVERRIDE }
    );
    if (version === null) return failure(staleAfterClaim(trip.version));
    const receipt = receiptForStatus(trip, version, "Planning", "amended");
    await storeAmendment(tx, actor, tripId, input, command.payloadHash, receipt);
    await auditAmendment(tx, actor, tripId, trip.status, version, input);
    return failure({ ok: true, receipt });
  }

  if (trip.status !== "Released") {
    return failure({
      ok: false,
      code: "trip_not_amendable",
      message: "A released Trip can be amended only before execution starts.",
    });
  }

  const stops = await tx.tripStop.findMany({
    where: { orgId: actor.orgId, tripId },
    orderBy: [{ sequence: "asc" }, { id: "asc" }],
    select: { id: true, sequence: true, status: true },
  });
  if (input.action === "cancel_stop") {
    const stop = stops.find(({ id }) => id === input.stopId);
    if (!stop) {
      return failure({ ok: false, code: "stop_not_found", message: "Trip stop not found." });
    }
    if (stop.status === "Cancelled") {
      return failure({
        ok: false,
        code: "stop_state_conflict",
        message: "This stop is already cancelled.",
      });
    }
    const inUse = await tx.vehicleMovement.count({
      where: {
        orgId: actor.orgId,
        tripId,
        removedAt: null,
        OR: [{ pickupStopId: input.stopId }, { deliveryStopId: input.stopId }],
      },
    });
    if (inUse > 0) {
      return failure({
        ok: false,
        code: "stop_in_use",
        message: "This stop is still required by active freight and cannot be cancelled.",
      });
    }
  }

  let reorderPlan: ReturnType<typeof planStopReorder> | null = null;
  if (input.action === "reorder_stops") {
    try {
      reorderPlan = planStopReorder(stops, input.stopIds);
    } catch (error) {
      if (error instanceof StopOrderError) {
        return failure({ ok: false, code: "invalid_stop_order", message: error.message });
      }
      throw error;
    }
    if (!reorderPlan.changed) {
      return failure({
        ok: false,
        code: "invalid_stop_order",
        message: "Change the stop order before saving an amendment.",
      });
    }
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
    const prospective = reorderPlan.finalWrites.length > 0
      ? reorderPlan.finalWrites.map(({ stopId, sequence }) => ({ id: stopId, sequence }))
      : stops;
    const integrity = analyzeTripCapacity(prospective, movements, null);
    if (integrity.capacityStatus === "invalid") {
      return failure({
        ok: false,
        code: "invalid_movement_order",
        message: integrity.issues[0]?.message ?? "The amendment breaks the movement plan.",
      });
    }
  }

  const version = await claimTripVersion(
    tx,
    actor.orgId,
    tripId,
    input.expectedVersion,
    ["Released"]
  );
  if (version === null) return failure(staleAfterClaim(trip.version));
  if (input.action === "cancel_stop") {
    const updated = await tx.tripStop.updateMany({
      // prisma-not-ok: TripStop.status is required and defaults to "Planned".
      where: { id: input.stopId, orgId: actor.orgId, tripId, status: { not: "Cancelled" } },
      data: { status: "Cancelled", exceptionReason: input.reason },
    });
    if (updated.count !== 1) throw new Error("Trip stop changed after version claim");
  } else if (reorderPlan?.changed) {
    const parked = await tx.$executeRaw`
      UPDATE "TripStop"
      SET "sequence" = "sequence" + ${reorderPlan.parkOffset}, "updatedAt" = now()
      WHERE "orgId" = ${actor.orgId} AND "tripId" = ${tripId}`;
    if (parked !== stops.length) throw new Error("Trip stop set changed during amendment");
    for (const write of reorderPlan.finalWrites) {
      const updated = await tx.tripStop.updateMany({
        where: { id: write.stopId, orgId: actor.orgId, tripId },
        data: { sequence: write.sequence },
      });
      if (updated.count !== 1) throw new Error("Trip stop disappeared during amendment");
    }
  }

  const receipt = receiptForStatus(
    trip,
    version,
    "Released",
    "amended",
    input.action === "cancel_stop" ? input.stopId : undefined
  );
  await storeAmendment(tx, actor, tripId, input, command.payloadHash, receipt);
  await auditAmendment(tx, actor, tripId, trip.status, version, input);
  return {
    write: { ok: true, receipt },
    notification: trip.driverId
      ? {
          orgId: actor.orgId,
          driverId: trip.driverId,
          tripId,
          tripNumber: trip.tripNumber,
          version,
          kind: "amended",
          loadCount: await tx.tripLoad.count({
            where: { orgId: actor.orgId, tripId, removedAt: null },
          }),
        }
      : null,
  };
}

async function storeAmendment(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  input: TripAmendInput,
  payloadHash: string,
  receipt: Extract<TripWriteResult, { ok: true }>["receipt"]
) {
  await storeTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "amend",
    actorUserId: actor.userId,
    expectedVersion: input.expectedVersion,
    payloadHash,
    receipt,
    resultDetails: { action: input.action, reason: input.reason },
  });
}

async function auditAmendment(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  beforeStatus: string,
  version: number,
  input: TripAmendInput
) {
  await logActionCritical(actor, {
    action: "trip.amend",
    entityType: "Trip",
    entityId: tripId,
    changes: {
      before: { status: beforeStatus, version: input.expectedVersion },
      after: { version, amendmentAction: input.action, reason: input.reason },
    },
    route: `/api/trips/${tripId}/amend`,
  }, tx);
}
