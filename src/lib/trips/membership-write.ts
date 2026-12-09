import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import type { OrgSession } from "@/lib/require-auth";
import {
  storeTripCommand,
  type TripCommandName,
  type TripWriteResult,
} from "./command-store";
import { TRIP_STOP_PARK_OFFSET } from "./stop-order";
import {
  claimPlanningTripVersion,
  receiptFor,
  staleAfterClaim,
  type PlanningTripRow,
} from "./write-core";

const POSTGRES_INTEGER_MAX = 2_147_483_647;

export interface TripMembershipStopWrite {
  id: string;
  sequence: number;
  locationType: string | null;
  purpose: string | null;
  name: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface TripMembershipMovementWrite {
  vehicleId: string;
  pickupStopId: string;
  deliveryStopId: string;
  capacityUnits: number;
}

function assertFinalOrder(input: {
  existingStops: readonly { id: string; sequence: number }[];
  newStops: readonly TripMembershipStopWrite[];
  finalStopOrderIds: readonly string[];
}): void {
  const allIds = [
    ...input.existingStops.map(({ id }) => id),
    ...input.newStops.map(({ id }) => id),
  ];
  if (
    new Set(allIds).size !== allIds.length ||
    input.finalStopOrderIds.length !== allIds.length ||
    new Set(input.finalStopOrderIds).size !== allIds.length ||
    input.finalStopOrderIds.some((id) => !allIds.includes(id))
  ) {
    throw new Error("Trip opportunity final stop order is not an exact permutation");
  }
  if (input.existingStops.some(({ sequence }) =>
    !Number.isSafeInteger(sequence) ||
    sequence < 1 ||
    sequence > POSTGRES_INTEGER_MAX - TRIP_STOP_PARK_OFFSET
  )) {
    throw new Error("Trip stop sequence cannot be parked safely");
  }
}

/**
 * The shared all-or-nothing membership persistence boundary. Callers complete
 * every refusal before entering this function. A supplied final order parks
 * all existing sequences before any final write because the unique is
 * immediate and non-deferrable.
 */
export async function commitTripMembership(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  input: {
    trip: PlanningTripRow;
    tripId: string;
    loadId: string;
    requestId: string;
    expectedVersion: number;
    command: Extract<TripCommandName, "add_load">;
    payloadHash: string;
    newStops: TripMembershipStopWrite[];
    movements: TripMembershipMovementWrite[];
    existingStops?: Array<{ id: string; sequence: number }>;
    finalStopOrderIds?: string[];
    auditRoute: string;
    auditAfter?: Record<string, unknown>;
    resultDetails?: Prisma.InputJsonObject;
  }
): Promise<TripWriteResult> {
  const existingStops = input.existingStops ?? [];
  if (input.finalStopOrderIds) {
    assertFinalOrder({
      existingStops,
      newStops: input.newStops,
      finalStopOrderIds: input.finalStopOrderIds,
    });
  }
  const version = await claimPlanningTripVersion(
    tx,
    actor.orgId,
    input.tripId,
    input.expectedVersion
  );
  if (version === null) return staleAfterClaim(input.trip.version);

  if (input.finalStopOrderIds) {
    const parked = await tx.$executeRaw`
      UPDATE "TripStop"
      SET "sequence" = "sequence" + ${TRIP_STOP_PARK_OFFSET}, "updatedAt" = now()
      WHERE "orgId" = ${actor.orgId} AND "tripId" = ${input.tripId}`;
    if (parked !== existingStops.length) {
      throw new Error("Trip stop set changed before opportunity acceptance");
    }
  }

  const membershipId = randomUUID();
  const membership = await tx.tripLoad.create({
    data: {
      id: membershipId,
      orgId: actor.orgId,
      tripId: input.tripId,
      loadId: input.loadId,
      addedByUserId: actor.userId,
    },
    select: { id: true },
  });
  const sequenceById = input.finalStopOrderIds
    ? new Map(input.finalStopOrderIds.map((id, index) => [id, index + 1]))
    : null;
  await tx.tripStop.createMany({
    data: input.newStops.map((stop) => ({
      ...stop,
      sequence: sequenceById?.get(stop.id) ?? stop.sequence,
      orgId: actor.orgId,
      tripId: input.tripId,
    })),
  });
  if (sequenceById) {
    for (const stop of existingStops) {
      const sequence = sequenceById.get(stop.id);
      if (sequence == null) throw new Error("Existing Trip stop is absent from final order");
      const updated = await tx.tripStop.updateMany({
        where: { id: stop.id, orgId: actor.orgId, tripId: input.tripId },
        data: { sequence },
      });
      if (updated.count !== 1) throw new Error("Trip stop disappeared during opportunity acceptance");
    }
  }
  await tx.vehicleMovement.createMany({
    data: input.movements.map((movement) => ({
      id: randomUUID(),
      orgId: actor.orgId,
      tripId: input.tripId,
      tripLoadId: membership.id,
      loadId: input.loadId,
      ...movement,
    })),
  });
  const receipt = receiptFor(input.trip, version, "load_added", membership.id);
  await storeTripCommand(tx, {
    orgId: actor.orgId,
    tripId: input.tripId,
    requestId: input.requestId,
    command: input.command,
    actorUserId: actor.userId,
    expectedVersion: input.expectedVersion,
    payloadHash: input.payloadHash,
    receipt,
    ...(input.resultDetails ? { resultDetails: input.resultDetails } : {}),
  });
  await logActionCritical(actor, {
    action: "trip.load.add",
    entityType: "Trip",
    entityId: input.tripId,
    changes: {
      before: { version: input.expectedVersion },
      after: {
        version,
        loadId: input.loadId,
        membershipId: membership.id,
        ...input.auditAfter,
      },
    },
    route: input.auditRoute,
  }, tx);
  return { ok: true, receipt };
}
