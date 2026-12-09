import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { logActionCritical } from "@/lib/audit-critical";
import type { OrgSession } from "@/lib/require-auth";
import {
  beginTripPlanningCandidateCommand,
  planningCandidateIdempotencyCollision,
  storeTripPlanningCandidateCommand,
  takeTripPlanningCandidateLock,
} from "./planning-candidate-command";
import type {
  TripPlanningCandidateCreateInput,
  TripPlanningCandidateFailure,
  TripPlanningCandidateMutationInput,
  TripPlanningCandidateReceipt,
  TripPlanningCandidateWriteResult,
} from "./planning-candidate-contract";
import {
  candidateLocationWriteData,
  verifyPermanentCandidateLocations,
} from "./planning-candidate-location";

async function requirePlanningTrip(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string
): Promise<TripPlanningCandidateFailure | null> {
  await takeAdvisoryXactLock(tx, `${orgId}:trip:${tripId}`);
  const trip = await tx.trip.findFirst({
    where: { orgId, id: tripId },
    select: { status: true },
  });
  if (!trip) {
    return { ok: false, code: "candidate_trip_not_found", message: "Trip not found." };
  }
  if (trip.status !== "Planning") {
    return {
      ok: false,
      code: "candidate_trip_not_planning",
      message: "Planning candidates can be attached only to a Planning Trip.",
    };
  }
  return null;
}

export async function createTripPlanningCandidate(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  input: TripPlanningCandidateCreateInput,
  now = new Date()
): Promise<TripPlanningCandidateWriteResult> {
  const { requestId, ...payload } = input;
  const command = await beginTripPlanningCandidateCommand(tx, {
    orgId: actor.orgId,
    candidateId: null,
    requestId,
    command: "create",
    payload,
  });
  if (command.kind === "collision") return planningCandidateIdempotencyCollision();
  if (command.kind === "replay") return { ok: true, receipt: command.receipt };

  const candidateId = randomUUID();
  await takeTripPlanningCandidateLock(tx, actor.orgId, candidateId);
  const locations = verifyPermanentCandidateLocations(input, actor, now);
  if (!locations.ok) return locations;
  const tripId = input.tripId ?? null;
  if (tripId) {
    const failure = await requirePlanningTrip(tx, actor.orgId, tripId);
    if (failure) return failure;
  }
  const candidate = await tx.tripPlanningCandidate.create({
    data: {
      id: candidateId,
      orgId: actor.orgId,
      tripId,
      label: input.label,
      reference: input.reference ?? null,
      notes: input.notes ?? null,
      provisionalGrossCents: input.provisionalGrossCents ?? null,
      capacityUnits: input.capacityUnits,
      createdByUserId: actor.userId,
      updatedByUserId: actor.userId,
      ...candidateLocationWriteData(locations),
    },
    select: { id: true, status: true, version: true, tripId: true },
  });
  const receipt: TripPlanningCandidateReceipt = {
    candidateId: candidate.id,
    status: candidate.status as TripPlanningCandidateReceipt["status"],
    version: candidate.version,
    tripId: candidate.tripId,
    effect: "created",
  };
  await storeTripPlanningCandidateCommand(tx, {
    orgId: actor.orgId,
    requestId,
    command: "create",
    actorUserId: actor.userId,
    expectedVersion: null,
    payloadHash: command.payloadHash,
    receipt,
  });
  await logActionCritical(actor, {
    action: "trip.planning_candidate.create",
    entityType: "TripPlanningCandidate",
    entityId: candidate.id,
    changes: {
      after: {
        version: candidate.version,
        status: candidate.status,
        tripId: candidate.tripId,
        capacityUnits: input.capacityUnits,
        provisionalGrossCents: input.provisionalGrossCents ?? null,
      },
    },
    route: "/api/trips/planning-candidates",
  }, tx);
  return { ok: true, receipt };
}

export async function mutateTripPlanningCandidate(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  candidateId: string,
  input: TripPlanningCandidateMutationInput,
  now = new Date()
): Promise<TripPlanningCandidateWriteResult> {
  await takeTripPlanningCandidateLock(tx, actor.orgId, candidateId);
  const { requestId, ...payload } = input;
  const command = await beginTripPlanningCandidateCommand(tx, {
    orgId: actor.orgId,
    candidateId,
    requestId,
    command: input.action,
    payload,
  });
  if (command.kind === "collision") return planningCandidateIdempotencyCollision();
  if (command.kind === "replay") return { ok: true, receipt: command.receipt };

  const candidate = await tx.tripPlanningCandidate.findFirst({
    where: { orgId: actor.orgId, id: candidateId },
    select: { id: true, status: true, version: true, tripId: true },
  });
  if (!candidate) {
    return { ok: false, code: "candidate_not_found", message: "Planning candidate not found." };
  }
  if (candidate.status !== "Active") {
    return {
      ok: false,
      code: "candidate_not_active",
      message: "This planning candidate is no longer active.",
      currentVersion: candidate.version,
    };
  }
  if (candidate.version !== input.expectedVersion) {
    return {
      ok: false,
      code: "candidate_stale",
      message: "This planning candidate changed. Refresh and try again.",
      currentVersion: candidate.version,
    };
  }

  let patch: Prisma.TripPlanningCandidateUncheckedUpdateManyInput;
  let effect: TripPlanningCandidateReceipt["effect"];
  if (input.action === "update") {
    if (candidate.tripId) {
      const failure = await requirePlanningTrip(tx, actor.orgId, candidate.tripId);
      if (failure) return failure;
    }
    const locations = verifyPermanentCandidateLocations(input, actor, now);
    if (!locations.ok) return locations;
    patch = {
      label: input.label,
      reference: input.reference,
      notes: input.notes,
      provisionalGrossCents: input.provisionalGrossCents,
      capacityUnits: input.capacityUnits,
      ...candidateLocationWriteData(locations),
    };
    effect = "updated";
  } else if (input.action === "attach") {
    if (input.tripId) {
      const failure = await requirePlanningTrip(tx, actor.orgId, input.tripId);
      if (failure) return failure;
    }
    patch = { tripId: input.tripId };
    effect = input.tripId ? "attached" : "detached";
  } else {
    patch = { status: "Dismissed", dismissedAt: now };
    effect = "dismissed";
  }

  const nextVersion = input.expectedVersion + 1;
  const updated = await tx.tripPlanningCandidate.updateMany({
    where: {
      orgId: actor.orgId,
      id: candidateId,
      status: "Active",
      version: input.expectedVersion,
    },
    data: {
      ...patch,
      updatedByUserId: actor.userId,
      version: { increment: 1 },
    },
  });
  if (updated.count !== 1) {
    return {
      ok: false,
      code: "candidate_stale",
      message: "This planning candidate changed. Refresh and try again.",
      currentVersion: candidate.version,
    };
  }
  const receipt: TripPlanningCandidateReceipt = {
    candidateId,
    status: input.action === "dismiss" ? "Dismissed" : "Active",
    version: nextVersion,
    tripId: input.action === "attach" ? input.tripId : candidate.tripId,
    effect,
  };
  await storeTripPlanningCandidateCommand(tx, {
    orgId: actor.orgId,
    requestId,
    command: input.action,
    actorUserId: actor.userId,
    expectedVersion: input.expectedVersion,
    payloadHash: command.payloadHash,
    receipt,
  });
  await logActionCritical(actor, {
    action: "trip.planning_candidate.mutate",
    entityType: "TripPlanningCandidate",
    entityId: candidateId,
    changes: {
      before: { version: candidate.version, status: candidate.status, tripId: candidate.tripId },
      after: { version: nextVersion, status: receipt.status, tripId: receipt.tripId, effect },
    },
    route: `/api/trips/planning-candidates/${candidateId}`,
  }, tx);
  return { ok: true, receipt };
}
