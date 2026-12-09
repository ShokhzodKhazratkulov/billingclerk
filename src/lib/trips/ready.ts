import "server-only";

import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import type { OrgSession } from "@/lib/require-auth";
import type { TripReadyInput } from "./contract";
import {
  beginTripCommand,
  idempotencyCollision,
  storeTripCommand,
  type TripWriteResult,
} from "./command-store";
import {
  CLEARED_CAPACITY_OVERRIDE,
  acceptedCapacityOverride,
} from "./capacity-override";
import { readTripReadiness } from "./readiness-read";
import {
  checkTripVersion,
  claimTripVersion,
  readTripCommandRow,
  receiptForStatus,
  staleAfterClaim,
} from "./write-core";

export async function markTripReady(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  input: TripReadyInput
): Promise<TripWriteResult> {
  const capacityOverrideReason = input.capacityOverrideReason?.trim() || null;
  const command = await beginTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "ready",
    payload: { expectedVersion: input.expectedVersion, capacityOverrideReason },
  });
  if (command.kind === "collision") return idempotencyCollision();
  if (command.kind === "replay") return { ok: true, receipt: command.receipt };

  const trip = await readTripCommandRow(tx, actor.orgId, tripId);
  const versionFailure = checkTripVersion(trip, input.expectedVersion);
  if (versionFailure) return versionFailure;
  if (!trip) throw new Error("Trip version check returned no row without a failure");
  if (trip.status !== "Planning") {
    return {
      ok: false,
      code: "trip_not_planning",
      message: "Only a Planning Trip can be marked ready.",
    };
  }

  const readiness = await readTripReadiness(tx, actor.orgId, tripId, {
    actorRole: actor.role,
    reason: capacityOverrideReason,
  });
  if (!readiness) {
    return { ok: false, code: "trip_not_found", message: "Trip not found." };
  }
  if (!readiness.ready) {
    return {
      ok: false,
      code: "trip_not_ready",
      message: "Resolve the Trip readiness blockers before marking it ready.",
      details: {
        blockers: readiness.blockers,
        checks: readiness.checks,
      },
    };
  }

  const capacityWasOverridden = readiness.checks.some(
    (check) => check.code === "capacity" && check.outcome === "overridden"
  );
  // The override is durable state, not a receipt footnote: Release replays it,
  // and it is pinned to the digest of the exact plan it just approved.
  const overrideColumns = capacityWasOverridden && capacityOverrideReason
    ? acceptedCapacityOverride(
        capacityOverrideReason,
        actor.role,
        readiness.capacityPlanDigest
      )
    : CLEARED_CAPACITY_OVERRIDE;
  const version = await claimTripVersion(
    tx,
    actor.orgId,
    tripId,
    input.expectedVersion,
    ["Planning"],
    { status: "Ready", ...overrideColumns }
  );
  if (version === null) return staleAfterClaim(trip.version);
  const receipt = receiptForStatus(trip, version, "Ready", "marked_ready");
  await storeTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "ready",
    actorUserId: actor.userId,
    expectedVersion: input.expectedVersion,
    payloadHash: command.payloadHash,
    receipt,
    resultDetails: {
      readiness: readiness as unknown as Prisma.InputJsonObject,
      ...(capacityWasOverridden && capacityOverrideReason
        ? { capacityOverrideReason }
        : {}),
    },
  });
  await logActionCritical(actor, {
    action: "trip.ready",
    entityType: "Trip",
    entityId: tripId,
    changes: {
      before: { status: trip.status, version: input.expectedVersion },
      after: {
        status: "Ready",
        version,
        ...(capacityWasOverridden ? overrideColumns : {}),
      },
    },
    route: `/api/trips/${tripId}/ready`,
  }, tx);
  return { ok: true, receipt };
}
