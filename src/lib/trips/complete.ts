import "server-only";
import { lockLoadDriverRowsTx } from "@/lib/p6/load-update-guard";
import { takePtiSettingsLock } from "@/lib/pti-settings";

import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import type { OrgSession } from "@/lib/require-auth";
import type { TripCompleteInput } from "./contract";
import { takeTripLoadCloseoutLocks } from "./closeout-lock";
import {
  beginTripCommand,
  idempotencyCollision,
  storeTripCommand,
  type TripWriteResult,
} from "./command-store";
import { readTripCloseout } from "./closeout-read";
import {
  checkTripVersion,
  claimTripVersion,
  readTripCommandRow,
  receiptForStatus,
  staleAfterClaim,
} from "./write-core";

export async function completeTrip(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  input: TripCompleteInput
): Promise<TripWriteResult> {
  const actualMiles = input.actualMiles === undefined ? undefined : input.actualMiles;
  const overrideReason = input.overrideReason?.trim() || null;
  const discovered = await tx.trip.findFirst({
    where: { id: tripId, orgId: actor.orgId },
    select: {
      driverId: true,
      tripLoads: { where: { removedAt: null }, select: { loadId: true } },
    },
  });
  if (!discovered) return { ok: false, code: "trip_not_found", message: "Trip not found." };
  await lockLoadDriverRowsTx(tx, actor.orgId, [discovered.driverId]);
  await takeTripLoadCloseoutLocks(
    tx,
    actor.orgId,
    discovered.tripLoads.map(({ loadId }) => loadId)
  );
  const command = await beginTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "complete",
    payload: { expectedVersion: input.expectedVersion, actualMiles, overrideReason },
  });
  if (command.kind === "collision") return idempotencyCollision();
  if (command.kind === "replay") return { ok: true, receipt: command.receipt };

  const trip = await readTripCommandRow(tx, actor.orgId, tripId);
  const versionFailure = checkTripVersion(trip, input.expectedVersion);
  if (versionFailure) return versionFailure;
  if (!trip) throw new Error("Trip version check returned no row without a failure");
  if (trip.driverId !== discovered.driverId) return staleAfterClaim(trip.version);
  if (trip.status !== "AllDelivered") {
    return {
      ok: false,
      code: "trip_not_all_delivered",
      message: "Office closeout starts only after every active movement is delivered.",
    };
  }
  await takePtiSettingsLock(tx, actor.orgId);
  const closeout = await readTripCloseout(tx, actor.orgId, tripId, actualMiles);
  if (!closeout) return { ok: false, code: "trip_not_found", message: "Trip not found." };
  if (closeout.hardBlockers.length > 0) {
    return {
      ok: false,
      code: "trip_closeout_blocked",
      message: "Resolve the safety or freight blockers before completing this Trip.",
      details: { closeout },
    };
  }
  if (closeout.warnings.length > 0 && !overrideReason) {
    return {
      ok: false,
      code: "trip_closeout_warning",
      message: "Review the closeout warnings or provide an office override reason.",
      details: { closeout },
    };
  }

  const completedAt = new Date();
  const version = await claimTripVersion(
    tx,
    actor.orgId,
    tripId,
    input.expectedVersion,
    ["AllDelivered"],
    {
      status: "Completed",
      completedAt,
      ...(actualMiles !== undefined ? { actualMiles } : {}),
    }
  );
  if (version === null) return staleAfterClaim(trip.version);
  const receipt = receiptForStatus(trip, version, "Completed", "completed");
  await storeTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "complete",
    actorUserId: actor.userId,
    expectedVersion: input.expectedVersion,
    payloadHash: command.payloadHash,
    receipt,
    resultDetails: {
      closeout: closeout as unknown as Prisma.InputJsonObject,
      ...(overrideReason ? { overrideReason } : {}),
    },
  });
  await logActionCritical(actor, {
    action: "trip.complete",
    entityType: "Trip",
    entityId: tripId,
    changes: {
      before: { status: trip.status, version: input.expectedVersion },
      after: { status: "Completed", version, completedAt, actualMiles, overrideReason },
    },
    route: `/api/trips/${tripId}/complete`,
  }, tx);
  return { ok: true, receipt };
}
