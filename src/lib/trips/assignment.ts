import "server-only";

import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import { lockFleetAssetSelectionsForAssignment } from "@/lib/loads/equipment-assignment";
import { lockLoadDriverRowsTx } from "@/lib/p6/load-update-guard";
import type { OrgSession } from "@/lib/require-auth";
import type { TripAssignment } from "./contract";
import {
  beginTripCommand,
  idempotencyCollision,
  storeTripCommand,
  type TripWriteResult,
} from "./command-store";
import { validateTripResources } from "./resource-validation";
import {
  claimPlanningTripVersion,
  isTripWriteFailure,
  readPlanningTrip,
  receiptFor,
  staleAfterClaim,
} from "./write-core";

export async function assignTripResources(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  input: TripAssignment
): Promise<TripWriteResult> {
  const payload = {
    expectedVersion: input.expectedVersion,
    driverId: input.driverId,
    truckId: input.truckId,
    trailerId: input.trailerId,
  };
  // Discover without authority, then take the shared assignment prefix BEFORE
  // the Trip lock. Driver -> fleet assets -> Trip prevents the deadlock shape
  // where another assignment writer owns Driver while this path owns Trip.
  const discovered = await tx.trip.findFirst({
    where: { id: tripId, orgId: actor.orgId },
    select: { driverId: true, truckId: true, trailerId: true },
  });
  await lockLoadDriverRowsTx(tx, actor.orgId, [discovered?.driverId, input.driverId]);
  await lockFleetAssetSelectionsForAssignment(tx, actor.orgId, [
    { truckId: discovered?.truckId, trailerId: discovered?.trailerId },
    { truckId: input.truckId, trailerId: input.trailerId },
  ]);
  const command = await beginTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "assign_resources",
    payload,
  });
  if (command.kind === "collision") return idempotencyCollision();
  if (command.kind === "replay") return { ok: true, receipt: command.receipt };

  const trip = await readPlanningTrip(tx, actor.orgId, tripId, input.expectedVersion);
  if (isTripWriteFailure(trip)) return trip;
  const resourceFailure = await validateTripResources(tx, actor.orgId, input, {
    window: {
      plannedStartAt: trip.plannedStartAt,
      plannedEndAt: trip.plannedEndAt,
    },
    excludeTripId: tripId,
    locksAlreadyHeld: true,
  });
  if (resourceFailure) return resourceFailure;

  const version = await claimPlanningTripVersion(
    tx,
    actor.orgId,
    tripId,
    input.expectedVersion,
    {
      driverId: input.driverId,
      truckId: input.truckId,
      trailerId: input.trailerId,
    }
  );
  if (version === null) return staleAfterClaim(trip.version);
  const receipt = receiptFor(trip, version, "resources_assigned");
  await storeTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "assign_resources",
    actorUserId: actor.userId,
    expectedVersion: input.expectedVersion,
    payloadHash: command.payloadHash,
    receipt,
  });
  await logActionCritical(actor, {
    action: "trip.resources.assign",
    entityType: "Trip",
    entityId: tripId,
    changes: {
      before: { version: input.expectedVersion },
      after: { version, driverId: input.driverId, truckId: input.truckId, trailerId: input.trailerId },
    },
    route: `/api/trips/${tripId}/assignment`,
  }, tx);
  return { ok: true, receipt };
}
