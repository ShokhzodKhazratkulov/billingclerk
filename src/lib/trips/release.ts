import "server-only";

import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import { lockFleetAssetSelectionsForAssignment } from "@/lib/loads/equipment-assignment";
import { workflowReassignmentDecision } from "@/lib/mobile/assignment-contract";
import { reconcileAssignedWorkflow } from "@/lib/mobile/load-assignment-server";
import type { TripPlanNotification } from "@/lib/mobile/operations-notifications";
import {
  lockLoadDriverRowsTx,
  lockOrdersThenLoadsTx,
} from "@/lib/p6/load-update-guard";
import type { OrgSession } from "@/lib/require-auth";
import type { TripReleaseInput } from "./contract";
import {
  beginTripCommand,
  idempotencyCollision,
  storeTripCommand,
  type TripWriteFailure,
  type TripWriteResult,
} from "./command-store";
import type { TripReadinessSnapshot } from "./types";
import { pinnedCapacityOverride } from "./capacity-override";
import { takeLoadOwnerLock } from "./ownership";
import { readTripReadiness } from "./readiness-read";
import {
  checkTripVersion,
  claimTripVersion,
  receiptForStatus,
  staleAfterClaim,
} from "./write-core";

const releasePlanInclude = {
  driver: { select: { id: true, name: true, status: true } },
  truck: { select: { id: true, unitNumber: true, status: true, archivedAt: true } },
  trailer: {
    select: {
      id: true,
      unitNumber: true,
      status: true,
      archivedAt: true,
      nominalVehicleCapacity: true,
    },
  },
  tripLoads: {
    where: { removedAt: null },
    orderBy: { loadId: "asc" as const },
    select: {
      id: true,
      loadId: true,
      addedAt: true,
      load: {
        select: {
          id: true,
          orderId: true,
          driverId: true,
          driverWorkflow: { select: { id: true, state: true } },
        },
      },
    },
  },
  stops: {
    orderBy: [{ sequence: "asc" as const }, { id: "asc" as const }],
    select: {
      id: true,
      sequence: true,
      name: true,
      address: true,
      city: true,
      state: true,
      purpose: true,
      appointmentStart: true,
      appointmentEnd: true,
      plannedArrivalAt: true,
      status: true,
    },
  },
  movements: {
    where: { removedAt: null },
    orderBy: { id: "asc" as const },
    select: {
      id: true,
      tripLoadId: true,
      loadId: true,
      vehicleId: true,
      pickupStopId: true,
      deliveryStopId: true,
      capacityUnits: true,
      status: true,
    },
  },
} satisfies Prisma.TripInclude;

type ReleasePlan = Prisma.TripGetPayload<{ include: typeof releasePlanInclude }>;

export interface ReleaseTripServiceResult {
  write: TripWriteResult;
  notification: TripPlanNotification | null;
}

function iso(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

/**
 * A Ready Trip that will not release deserves to be told WHICH thing changed.
 * All three of these are "not ready" to the version check, and every one of them
 * used to arrive as "The Trip changed after it was marked ready" — including the
 * two cases where the plan did not change at all.
 */
function overrideRefusal(
  readiness: TripReadinessSnapshot
): Pick<TripWriteFailure, "code" | "message"> {
  if (readiness.capacityOverrideStale) {
    return {
      code: "trip_capacity_override_stale",
      message: "The Trip plan changed after its capacity override was accepted, so the override no longer applies. Reopen planning and approve the override again.",
    };
  }
  if (readiness.capacityOverrideUnauthorized) {
    return {
      code: "trip_capacity_override_unauthorized",
      message: "The role that approved this Trip's capacity override is no longer allowed to override capacity. Reopen planning and re-approve it, or restore that role in Settings → Trip Operations.",
    };
  }
  return {
    code: "trip_not_ready",
    message: "The Trip changed after it was marked ready. Resolve the blockers and try again.",
  };
}

function releaseSnapshot(trip: ReleasePlan, version: number, releasedAt: Date) {
  return {
    version,
    capturedAt: releasedAt.toISOString(),
    driverId: trip.driverId,
    truckId: trip.truckId,
    trailerId: trip.trailerId,
    plannedStartAt: iso(trip.plannedStartAt),
    plannedEndAt: iso(trip.plannedEndAt),
    plannedMiles: trip.plannedMiles,
    loads: trip.tripLoads.map((membership) => ({
      membershipId: membership.id,
      loadId: membership.loadId,
      orderId: membership.load.orderId,
      addedAt: membership.addedAt.toISOString(),
    })),
    stops: trip.stops.map((stop) => ({
      ...stop,
      appointmentStart: iso(stop.appointmentStart),
      appointmentEnd: iso(stop.appointmentEnd),
      plannedArrivalAt: iso(stop.plannedArrivalAt),
    })),
    movements: trip.movements,
  };
}

/**
 * Release lock law: load-owner → Driver → fleet → Order → Load → Trip → request.
 * The load-owner prefix is stronger than the plan's older "Trip first" wording:
 * builder/direct assignment already use load-owner → Driver, so reversing it
 * here creates an ABBA deadlock on a stale builder proposal.
 */
export async function releaseTrip(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  input: TripReleaseInput
): Promise<ReleaseTripServiceResult> {
  const discovered = await tx.trip.findFirst({
    where: { id: tripId, orgId: actor.orgId },
    select: {
      driverId: true,
      truckId: true,
      trailerId: true,
      tripLoads: {
        where: { removedAt: null },
        select: {
          loadId: true,
          load: { select: { driverId: true, orderId: true } },
        },
      },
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
  await lockLoadDriverRowsTx(tx, actor.orgId, [
    discovered.driverId,
    ...discovered.tripLoads.map(({ load }) => load.driverId),
  ]);
  await lockFleetAssetSelectionsForAssignment(tx, actor.orgId, [{
    truckId: discovered.truckId,
    trailerId: discovered.trailerId,
  }]);
  await lockOrdersThenLoadsTx(
    tx,
    actor.orgId,
    discovered.tripLoads.map(({ loadId, load }) => ({
      loadId,
      orderId: load.orderId,
    }))
  );

  const command = await beginTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "release",
    payload: { expectedVersion: input.expectedVersion },
  });
  if (command.kind === "collision") {
    return { write: idempotencyCollision(), notification: null };
  }
  if (command.kind === "replay") {
    return { write: { ok: true, receipt: command.receipt }, notification: null };
  }

  const trip = await tx.trip.findFirst({
    where: { id: tripId, orgId: actor.orgId },
    include: releasePlanInclude,
  });
  const versionFailure = checkTripVersion(trip, input.expectedVersion);
  if (versionFailure) return { write: versionFailure, notification: null };
  if (!trip) throw new Error("Trip version check returned no row without a failure");
  if (trip.status !== "Ready") {
    return {
      write: {
        ok: false,
        code: "trip_not_ready_status",
        message: "Only a Ready Trip can be released.",
      },
      notification: null,
    };
  }

  // Release re-derives EVERY readiness rule, but replays the capacity override
  // this Trip was marked ready with — otherwise an overridden Trip could be
  // marked Ready and never released. The override is honored only while it is
  // still pinned to this exact plan (`capacityOverrideStale`) and its role still
  // holds the right under current Trip settings (re-checked by the evaluator).
  const readiness = await readTripReadiness(
    tx,
    actor.orgId,
    tripId,
    pinnedCapacityOverride(trip)
  );
  if (!readiness?.ready) {
    return {
      write: {
        ok: false,
        ...(readiness
          ? overrideRefusal(readiness)
          : { code: "trip_not_found" as const, message: "Trip not found." }),
        ...(readiness ? { details: { blockers: readiness.blockers, checks: readiness.checks } } : {}),
      },
      notification: null,
    };
  }
  if (!trip.driverId || !trip.driver || trip.driver.status !== "Active") {
    return {
      write: { ok: false, code: "driver_not_found", message: "The Trip driver is no longer active." },
      notification: null,
    };
  }

  const workflowBlockers = trip.tripLoads.flatMap(({ loadId, load }) => {
    const decision = workflowReassignmentDecision({
      currentDriverId: load.driverId,
      nextDriverId: trip.driverId,
      workflowState: load.driverWorkflow?.state ?? null,
    });
    return decision.allowed ? [] : [{ loadId, reason: decision.reason }];
  });
  if (workflowBlockers.length > 0) {
    return {
      write: {
        ok: false,
        code: "trip_projection_blocked",
        message: "Release was refused because a child load has already started Direct execution.",
        details: { blockers: workflowBlockers },
      },
      notification: null,
    };
  }

  const releasedAt = new Date();
  const version = await claimTripVersion(
    tx,
    actor.orgId,
    tripId,
    input.expectedVersion,
    ["Ready"],
    { status: "Released", releasedAt }
  );
  if (version === null) {
    return { write: staleAfterClaim(trip.version), notification: null };
  }

  await tx.$queryRaw`SELECT set_config('app.p6_canonical_write', 'on', true)`;
  for (const membership of trip.tripLoads) {
    const load = membership.load;
    const decision = workflowReassignmentDecision({
      currentDriverId: load.driverId,
      nextDriverId: trip.driverId,
      workflowState: load.driverWorkflow?.state ?? null,
    });
    if (!decision.allowed) {
      throw new Error("Trip release workflow decision changed under held locks");
    }
    const updated = await tx.load.updateMany({
      where: { id: membership.loadId, orgId: actor.orgId },
      data: {
        driverId: trip.driverId,
        driverAssigned: trip.driver.name,
        truckId: trip.truckId,
        trailerId: trip.trailerId,
      },
    });
    if (updated.count !== 1) throw new Error("Trip release child load disappeared under lock");
    await reconcileAssignedWorkflow({
      tx,
      orgId: actor.orgId,
      loadId: membership.loadId,
      workflow: load.driverWorkflow,
      nextDriverId: trip.driverId,
      shouldReconcile: decision.reconcileAssignedWorkflow,
    });
  }

  const receipt = receiptForStatus(trip, version, "Released", "released");
  const snapshot = releaseSnapshot(trip, version, releasedAt);
  await storeTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "release",
    actorUserId: actor.userId,
    expectedVersion: input.expectedVersion,
    payloadHash: command.payloadHash,
    receipt,
    resultDetails: {
      releaseSnapshot: snapshot as unknown as Prisma.InputJsonObject,
    },
  });
  await logActionCritical(actor, {
    action: "trip.release",
    entityType: "Trip",
    entityId: tripId,
    changes: {
      before: { status: trip.status, version: input.expectedVersion },
      after: {
        status: "Released",
        version,
        driverId: trip.driverId,
        loadIds: trip.tripLoads.map(({ loadId }) => loadId),
        releasedAt,
      },
    },
    route: `/api/trips/${tripId}/release`,
  }, tx);
  return {
    write: { ok: true, receipt },
    notification: {
      orgId: actor.orgId,
      driverId: trip.driverId,
      tripId,
      tripNumber: trip.tripNumber,
      version,
      kind: "released",
      loadCount: trip.tripLoads.length,
    },
  };
}
