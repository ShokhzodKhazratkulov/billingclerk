import "server-only";

import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import { lockFleetAssetSelectionsForAssignment } from "@/lib/loads/equipment-assignment";
import { lockLoadDriverRowsTx } from "@/lib/p6/load-update-guard";
import type { OrgSession } from "@/lib/require-auth";
import type { TripPlanUpdateInput } from "./contract";
import {
  beginTripCommand,
  idempotencyCollision,
  storeTripCommand,
  type TripWriteFailure,
  type TripWriteResult,
} from "./command-store";
import { resolvePermanentTripAnchor, type ResolvedTripAnchor } from "./planning-anchor";
import { validateTripResources } from "./resource-validation";
import {
  claimPlanningTripVersion,
  isTripWriteFailure,
  readPlanningTrip,
  receiptFor,
  staleAfterClaim,
} from "./write-core";

type AnchorMutation = TripPlanUpdateInput["startAnchor"];

function anchorPatch(
  prefix: "start" | "end",
  action: AnchorMutation,
  actor: Pick<OrgSession, "orgId" | "userId">,
  now: Date
): Prisma.TripUncheckedUpdateManyInput | TripWriteFailure {
  if (action.action === "keep") return {};
  let anchor: ResolvedTripAnchor | null = null;
  if (action.action === "replace") {
    const resolved = resolvePermanentTripAnchor(action.receipt, actor, now);
    if (!resolved.ok) return resolved.failure;
    anchor = resolved.anchor ?? null;
  }
  const values = anchor ?? {
    type: null,
    name: null,
    address: null,
    latitude: null,
    longitude: null,
  };
  return prefix === "start" ? {
    startAnchorType: values.type ?? null,
    startAnchorName: values.name ?? null,
    startAnchorAddress: values.address ?? null,
    startAnchorLat: values.latitude ?? null,
    startAnchorLng: values.longitude ?? null,
  } : {
    endAnchorType: values.type ?? null,
    endAnchorName: values.name ?? null,
    endAnchorAddress: values.address ?? null,
    endAnchorLat: values.latitude ?? null,
    endAnchorLng: values.longitude ?? null,
  };
}

function isFailure(
  value: Prisma.TripUncheckedUpdateManyInput | TripWriteFailure
): value is TripWriteFailure {
  return "ok" in value && value.ok === false;
}

export async function updateTripPlan(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  input: TripPlanUpdateInput,
  now = new Date()
): Promise<TripWriteResult> {
  const discovered = await tx.trip.findFirst({
    where: { orgId: actor.orgId, id: tripId },
    select: { driverId: true, truckId: true, trailerId: true },
  });
  await lockLoadDriverRowsTx(tx, actor.orgId, [discovered?.driverId]);
  await lockFleetAssetSelectionsForAssignment(tx, actor.orgId, [{
    truckId: discovered?.truckId,
    trailerId: discovered?.trailerId,
  }]);
  const { requestId, ...payload } = input;
  const command = await beginTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId,
    command: "update_plan",
    payload,
  });
  if (command.kind === "collision") return idempotencyCollision();
  if (command.kind === "replay") return { ok: true, receipt: command.receipt };

  const trip = await readPlanningTrip(tx, actor.orgId, tripId, input.expectedVersion);
  if (isTripWriteFailure(trip)) return trip;
  const resourceFailure = await validateTripResources(
    tx,
    actor.orgId,
    {
      driverId: trip.driverId,
      truckId: trip.truckId,
      trailerId: trip.trailerId,
    },
    {
      window: {
        plannedStartAt: input.plannedStartAt ? new Date(input.plannedStartAt) : null,
        plannedEndAt: input.plannedEndAt ? new Date(input.plannedEndAt) : null,
      },
      excludeTripId: tripId,
      locksAlreadyHeld: true,
    }
  );
  if (resourceFailure) return resourceFailure;

  const start = anchorPatch("start", input.startAnchor, actor, now);
  if (isFailure(start)) return start;
  const end = anchorPatch("end", input.endAnchor, actor, now);
  if (isFailure(end)) return end;
  const patch: Prisma.TripUncheckedUpdateManyInput = {
    ...(input.name === undefined ? {} : { name: input.name }),
    plannedStartAt: input.plannedStartAt ? new Date(input.plannedStartAt) : null,
    plannedEndAt: input.plannedEndAt ? new Date(input.plannedEndAt) : null,
    ...start,
    ...end,
  };
  const version = await claimPlanningTripVersion(
    tx,
    actor.orgId,
    tripId,
    input.expectedVersion,
    patch
  );
  if (version === null) return staleAfterClaim(trip.version);
  const receipt = receiptFor(trip, version, "plan_updated");
  await storeTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId,
    command: "update_plan",
    actorUserId: actor.userId,
    expectedVersion: input.expectedVersion,
    payloadHash: command.payloadHash,
    receipt,
  });
  await logActionCritical(actor, {
    action: "trip.plan.update",
    entityType: "Trip",
    entityId: tripId,
    changes: {
      before: {
        version: input.expectedVersion,
        plannedStartAt: trip.plannedStartAt?.toISOString() ?? null,
        plannedEndAt: trip.plannedEndAt?.toISOString() ?? null,
      },
      after: {
        version,
        plannedStartAt: input.plannedStartAt,
        plannedEndAt: input.plannedEndAt,
        startAnchorAction: input.startAnchor.action,
        endAnchorAction: input.endAnchor.action,
      },
    },
    route: `/api/trips/${tripId}/plan`,
  }, tx);
  return { ok: true, receipt };
}
