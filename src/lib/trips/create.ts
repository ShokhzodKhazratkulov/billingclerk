import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { logActionCritical } from "@/lib/audit-critical";
import type { OrgSession } from "@/lib/require-auth";
import type { CreateTripInput, CreateTripWireInput } from "./contract";
import {
  beginCreateTripCommand,
  idempotencyCollision,
  storeTripCommand,
  type TripMutationReceipt,
  type TripWriteResult,
} from "./command-store";
import { resolvePermanentTripAnchor } from "./planning-anchor";
import {
  attachPreparedTripPlanningCandidates,
  prepareTripPlanningCandidateSelections,
  type PreparedCandidateSelections,
} from "./planning-candidate-attach";
import { validateTripResources } from "./resource-validation";
import { allocateTripNumber } from "./trip-number";

function anchorData(
  prefix: "start" | "end",
  anchor: CreateTripInput["startAnchor"]
): Record<string, string | number | null> {
  if (!anchor) return {};
  return prefix === "start"
    ? {
        startAnchorType: anchor.type ?? null,
        startAnchorName: anchor.name ?? null,
        startAnchorAddress: anchor.address ?? null,
        startAnchorLat: anchor.latitude ?? null,
        startAnchorLng: anchor.longitude ?? null,
      }
    : {
        endAnchorType: anchor.type ?? null,
        endAnchorName: anchor.name ?? null,
        endAnchorAddress: anchor.address ?? null,
        endAnchorLat: anchor.latitude ?? null,
        endAnchorLng: anchor.longitude ?? null,
      };
}

export async function createTrip(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  input: CreateTripInput
): Promise<TripWriteResult> {
  const { requestId, ...businessInput } = input;
  const command = await beginCreateTripCommand(tx, {
    orgId: actor.orgId,
    requestId,
    payload: businessInput,
  });
  if (command.kind === "collision") return idempotencyCollision();
  if (command.kind === "replay") return { ok: true, receipt: command.receipt };

  return persistTrip(tx, actor, input, command.payloadHash);
}

/** Public create path: replay is resolved before short-lived receipt checks. */
export async function createTripFromWire(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  input: CreateTripWireInput,
  now = new Date()
): Promise<TripWriteResult> {
  const {
    requestId,
    startAnchorReceipt,
    endAnchorReceipt,
    candidateSelections,
    ...businessInput
  } = input;
  const command = await beginCreateTripCommand(tx, {
    orgId: actor.orgId,
    requestId,
    payload: {
      wireVersion: 1,
      ...businessInput,
      startAnchorReceipt: startAnchorReceipt ?? null,
      endAnchorReceipt: endAnchorReceipt ?? null,
      candidateSelections,
    },
  });
  if (command.kind === "collision") return idempotencyCollision();
  if (command.kind === "replay") return { ok: true, receipt: command.receipt };

  const start = resolvePermanentTripAnchor(startAnchorReceipt, actor, now);
  if (!start.ok) return start.failure;
  const end = resolvePermanentTripAnchor(endAnchorReceipt, actor, now);
  if (!end.ok) return end.failure;
  const prepared = await prepareTripPlanningCandidateSelections(
    tx,
    actor.orgId,
    candidateSelections
  );
  if (!prepared.ok) return prepared;
  return persistTrip(tx, actor, {
    requestId,
    ...businessInput,
    ...(start.anchor ? { startAnchor: start.anchor } : {}),
    ...(end.anchor ? { endAnchor: end.anchor } : {}),
  }, command.payloadHash, prepared);
}

async function persistTrip(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  input: CreateTripInput,
  payloadHash: string,
  preparedCandidates: PreparedCandidateSelections = { ok: true, selections: [] }
): Promise<TripWriteResult> {
  const requestId = input.requestId;

  const tripId = randomUUID();
  await takeAdvisoryXactLock(tx, `${actor.orgId}:trip:${tripId}`);
  const resources = {
    driverId: input.driverId ?? null,
    truckId: input.truckId ?? null,
    trailerId: input.trailerId ?? null,
  };
  const resourceFailure = await validateTripResources(tx, actor.orgId, resources, {
    window: {
      plannedStartAt: input.plannedStartAt ? new Date(input.plannedStartAt) : null,
      plannedEndAt: input.plannedEndAt ? new Date(input.plannedEndAt) : null,
    },
  });
  if (resourceFailure) return resourceFailure;

  // Keep this the final database statement before Trip.insert: AppConfig is a
  // global table and its counter-row lock is held until the transaction ends.
  const tripNumber = await allocateTripNumber(tx, actor.orgId);
  const trip = await tx.trip.create({
    data: {
      id: tripId,
      orgId: actor.orgId,
      tripNumber,
      name: input.name ?? null,
      dispatcherUserId: actor.userId,
      ...resources,
      plannedStartAt: input.plannedStartAt ? new Date(input.plannedStartAt) : null,
      plannedEndAt: input.plannedEndAt ? new Date(input.plannedEndAt) : null,
      ...anchorData("start", input.startAnchor),
      ...anchorData("end", input.endAnchor),
    },
    select: { id: true, tripNumber: true, status: true, version: true },
  });
  const receipt: TripMutationReceipt = {
    tripId: trip.id,
    tripNumber: trip.tripNumber,
    status: trip.status,
    version: trip.version,
    effect: "created",
  };
  await attachPreparedTripPlanningCandidates(tx, actor, {
    tripId: trip.id,
    tripRequestId: requestId,
    route: "/api/trips",
    prepared: preparedCandidates,
  });
  await storeTripCommand(tx, {
    orgId: actor.orgId,
    tripId: trip.id,
    requestId,
    command: "create",
    actorUserId: actor.userId,
    expectedVersion: null,
    payloadHash,
    receipt,
  });
  await logActionCritical(actor, {
    action: "trip.create",
    entityType: "Trip",
    entityId: trip.id,
    changes: {
      after: {
        tripNumber: trip.tripNumber,
        status: trip.status,
        version: trip.version,
        driverId: resources.driverId,
        truckId: resources.truckId,
        trailerId: resources.trailerId,
        planningCandidateIds: preparedCandidates.selections.map(({ id }) => id),
      },
    },
    route: "/api/trips",
  }, tx);
  return { ok: true, receipt };
}
