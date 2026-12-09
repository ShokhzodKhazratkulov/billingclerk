import "server-only";

import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import type { OrgSession } from "@/lib/require-auth";
import type { TripPlanNotification } from "@/lib/mobile/operations-notifications";
import type { TripCancelInput } from "./contract";
import {
  beginTripCommand,
  idempotencyCollision,
  storeTripCommand,
  type TripWriteResult,
} from "./command-store";
import { takeLoadOwnerLock } from "./ownership";
import {
  checkTripVersion,
  claimTripVersion,
  readTripCommandRow,
  receiptForStatus,
  staleAfterClaim,
} from "./write-core";
import { settledTripFailure } from "./settlement-guard";

export interface CancelTripServiceResult {
  write: TripWriteResult;
  notification: TripPlanNotification | null;
}

const CANCELLABLE_STATUSES = [
  "Planning",
  "Ready",
  "Released",
] as const;

async function releasedProjectionBlockers(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string,
  driverId: string | null
): Promise<{ loadIds: string[]; movementIds: string[] }> {
  const memberships = await tx.tripLoad.findMany({
    where: { orgId, tripId, removedAt: null },
    orderBy: { loadId: "asc" },
    select: {
      loadId: true,
      load: {
        select: {
          status: true,
          driverId: true,
          driverWorkflow: { select: { state: true } },
        },
      },
      movements: {
        where: { removedAt: null },
        orderBy: { id: "asc" },
        select: {
          id: true,
          status: true,
          pickedUpAt: true,
          deliveredAt: true,
        },
      },
    },
  });
  return {
    loadIds: memberships.flatMap(({ loadId, load }) =>
      load.status !== "Pending" ||
      load.driverId !== driverId ||
      (load.driverWorkflow != null && load.driverWorkflow.state !== "Assigned")
        ? [loadId]
        : []
    ),
    movementIds: memberships.flatMap(({ movements }) =>
      movements.flatMap((movement) =>
        movement.status !== "Planned" ||
        movement.pickedUpAt != null ||
        movement.deliveredAt != null
          ? [movement.id]
          : []
      )
    ),
  };
}

export async function cancelTrip(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  input: TripCancelInput
): Promise<CancelTripServiceResult> {
  const discovered = await tx.trip.findFirst({
    where: { id: tripId, orgId: actor.orgId },
    select: {
      tripLoads: { where: { removedAt: null }, select: { loadId: true } },
    },
  });
  if (!discovered) {
    return {
      write: { ok: false, code: "trip_not_found", message: "Trip not found." },
      notification: null,
    };
  }
  for (const loadId of discovered.tripLoads.map(({ loadId }) => loadId).sort()) {
    await takeLoadOwnerLock(tx, actor.orgId, loadId);
  }
  const command = await beginTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "cancel",
    payload: { expectedVersion: input.expectedVersion, reason: input.reason },
  });
  if (command.kind === "collision") {
    return { write: idempotencyCollision(), notification: null };
  }
  if (command.kind === "replay") {
    return { write: { ok: true, receipt: command.receipt }, notification: null };
  }

  const trip = await readTripCommandRow(tx, actor.orgId, tripId);
  const versionFailure = checkTripVersion(trip, input.expectedVersion);
  if (versionFailure) return { write: versionFailure, notification: null };
  if (!trip) throw new Error("Trip version check returned no row without a failure");
  if (!CANCELLABLE_STATUSES.includes(trip.status as typeof CANCELLABLE_STATUSES[number])) {
    return {
      write: {
        ok: false,
        code: "trip_not_amendable",
        message: trip.status === "Completed"
          ? "A completed Trip cannot be cancelled. Void its settlement workflow instead."
          : trip.status === "InProgress"
            ? "An in-progress Trip cannot be cancelled. Complete its execution path or use a governed recovery workflow."
            : trip.status === "AllDelivered"
              ? "A delivered Trip cannot be cancelled. Complete its office closeout instead."
          : "This Trip is already cancelled.",
      },
      notification: null,
    };
  }
  if (trip.status === "Released") {
    const blockers = await releasedProjectionBlockers(
      tx,
      actor.orgId,
      tripId,
      trip.driverId
    );
    if (blockers.loadIds.length > 0 || blockers.movementIds.length > 0) {
      return {
        write: {
          ok: false,
          code: "trip_projection_blocked",
          message:
            "Cancellation was refused because released freight is no longer in its pre-execution state. Keep this Trip as the execution owner.",
          details: blockers,
        },
        notification: null,
      };
    }
  }
  const settlementFailure = await settledTripFailure(tx, actor.orgId, tripId);
  if (settlementFailure) return { write: settlementFailure, notification: null };
  const cancelledAt = new Date();
  const version = await claimTripVersion(
    tx,
    actor.orgId,
    tripId,
    input.expectedVersion,
    CANCELLABLE_STATUSES,
    {
      status: "Cancelled",
      cancelledAt,
      cancellationReason: input.reason,
    }
  );
  if (version === null) {
    return { write: staleAfterClaim(trip.version), notification: null };
  }
  await tx.vehicleMovement.updateMany({
    where: { orgId: actor.orgId, tripId, removedAt: null },
    data: { removedAt: cancelledAt, status: "Removed" },
  });
  await tx.tripLoad.updateMany({
    where: { orgId: actor.orgId, tripId, removedAt: null },
    data: {
      removedAt: cancelledAt,
      removedByUserId: actor.userId,
      removalReason: input.reason,
    },
  });
  const receipt = receiptForStatus(trip, version, "Cancelled", "cancelled");
  await storeTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "cancel",
    actorUserId: actor.userId,
    expectedVersion: input.expectedVersion,
    payloadHash: command.payloadHash,
    receipt,
  });
  await logActionCritical(actor, {
    action: "trip.cancel",
    entityType: "Trip",
    entityId: tripId,
    changes: {
      before: { status: trip.status, version: input.expectedVersion },
      after: { status: "Cancelled", version, reason: input.reason },
    },
    route: `/api/trips/${tripId}/cancel`,
  }, tx);
  const shouldNotify = trip.driverId !== null && trip.status === "Released";
  return {
    write: { ok: true, receipt },
    notification: shouldNotify && trip.driverId
      ? {
          orgId: actor.orgId,
          driverId: trip.driverId,
          tripId,
          tripNumber: trip.tripNumber,
          version,
          kind: "cancelled",
          loadCount: discovered.tripLoads.length,
        }
      : null,
  };
}

/** Compatibility name retained for the existing service tests and callers. */
export async function cancelPlanningTrip(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  input: TripCancelInput
): Promise<TripWriteResult> {
  return (await cancelTrip(tx, actor, tripId, input)).write;
}
