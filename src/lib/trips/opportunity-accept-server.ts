import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { lockOrderThenLoadTx } from "@/lib/p6/load-update-guard";
import type { OrgSession } from "@/lib/require-auth";
import { analyzeTripCapacity } from "./capacity";
import type { TripOpportunityAcceptInput } from "./opportunity-accept-contract";
import {
  planOpportunityAcceptance,
  TripOpportunityAcceptancePlanError,
} from "./opportunity-accept-plan";
import { prepareTripOpportunityEvaluation } from "./opportunity-server";
import { readTripOpportunitySourceTx } from "./opportunity-source-server";
import { TripRoutePlanError } from "./route-plan-server";
import { tripCompensationMembershipFailure } from "./compensation-guard";
import {
  beginTripCommand,
  idempotencyCollision,
  type TripWriteFailure,
  type TripWriteResult,
} from "./command-store";
import { commitTripMembership } from "./membership-write";
import { takeLoadOwnerLock } from "./ownership";
import { settledLoadFailure } from "./settlement-guard";
import {
  isTripWriteFailure,
  readPlanningTrip,
} from "./write-core";

function stale(currentVersion: number): TripWriteFailure {
  return {
    ok: false,
    code: "opportunity_stale",
    message: "This Trip or its available Haulspan loads changed after review. Refresh suggestions.",
    currentVersion,
  };
}

function notEligible(
  message: string,
  details?: Record<string, unknown>
): TripWriteFailure {
  return {
    ok: false,
    code: "opportunity_not_eligible",
    message,
    ...(details ? { details } : {}),
  };
}

/** Accept one reviewed opportunity as one atomic add-load Trip command. */
export async function acceptTripOpportunity(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  input: TripOpportunityAcceptInput
): Promise<TripWriteResult> {
  await takeLoadOwnerLock(tx, actor.orgId, input.loadId);
  const command = await beginTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "add_load",
    payload: {
      expectedVersion: input.expectedVersion,
      sourceFingerprint: input.sourceFingerprint,
      loadId: input.loadId,
    },
  });
  if (command.kind === "collision") return idempotencyCollision();
  if (command.kind === "replay") return { ok: true, receipt: command.receipt };

  const trip = await readPlanningTrip(tx, actor.orgId, tripId, input.expectedVersion);
  if (isTripWriteFailure(trip)) return trip;
  const discovered = await tx.load.findFirst({
    where: { id: input.loadId, orgId: actor.orgId },
    select: { id: true, orderId: true },
  });
  if (!discovered) {
    return { ok: false, code: "load_not_found", message: "Load not found." };
  }
  await lockOrderThenLoadTx(tx, actor.orgId, discovered.id, discovered.orderId);

  let source;
  try {
    source = await readTripOpportunitySourceTx(
      tx,
      actor.orgId,
      tripId,
      input.expectedVersion
    );
  } catch (error) {
    if (error instanceof TripRoutePlanError && error.code === "trip_route_stale") {
      return stale(trip.version);
    }
    throw error;
  }
  if (!source) {
    return { ok: false, code: "trip_not_found", message: "Trip not found." };
  }
  if (source.sourceFingerprint !== input.sourceFingerprint) {
    return stale(source.tripVersion);
  }
  const evaluation = prepareTripOpportunityEvaluation(source);
  if ("status" in evaluation) {
    return notEligible(
      "This Trip cannot accept available freight until its planning blockers are resolved.",
      { blockers: evaluation.blockers }
    );
  }
  const prepared = evaluation.shortlisted.find(
    ({ load }) => load.loadId === input.loadId
  );
  if (!prepared) {
    const excluded = evaluation.preparation.excluded.find(
      ({ loadId }) => loadId === input.loadId
    );
    return notEligible(
      excluded
        ? "This load is no longer eligible for this Trip."
        : "This load is not in the reviewed opportunity shortlist.",
      excluded ? { reasons: excluded.reasons } : undefined
    );
  }

  const [existingStops, targetLoad] = await Promise.all([
    tx.tripStop.findMany({
      where: { orgId: actor.orgId, tripId },
      orderBy: [{ sequence: "asc" }, { id: "asc" }],
      select: { id: true, sequence: true, status: true },
    }),
    tx.load.findFirst({
      where: { id: input.loadId, orgId: actor.orgId },
      select: { settledOnSettlementId: true },
    }),
  ]);
  if (!targetLoad) {
    return { ok: false, code: "load_not_found", message: "Load not found." };
  }
  const compensationFailure = await tripCompensationMembershipFailure(
    tx,
    actor.orgId,
    input.loadId
  );
  if (compensationFailure) return compensationFailure;
  const settlementFailure = await settledLoadFailure(
    tx,
    actor.orgId,
    input.loadId,
    targetLoad.settledOnSettlementId
  );
  if (settlementFailure) return settlementFailure;

  let plan;
  try {
    plan = planOpportunityAcceptance({
      prepared,
      existingStops,
      pickupStopId: randomUUID(),
      deliveryStopId: randomUUID(),
    });
  } catch (error) {
    if (error instanceof TripOpportunityAcceptancePlanError) {
      return notEligible(error.message);
    }
    throw error;
  }
  const sequenceById = new Map(
    plan.finalStopIds.map((stopId, index) => [stopId, index + 1])
  );
  const capacity = analyzeTripCapacity(
    [
      ...existingStops.map((stop) => ({
        id: stop.id,
        sequence: sequenceById.get(stop.id) as number,
        status: stop.status as "Planned" | "EnRoute" | "Arrived" | "Working" | "Departed" | "Skipped" | "Cancelled",
      })),
      ...plan.newStops.map((stop) => ({ id: stop.id, sequence: stop.sequence })),
    ],
    [
      ...source.route.movements,
      ...plan.movements.map((movement, index) => ({
        id: `accepted-opportunity:${index + 1}`,
        ...movement,
        removedAt: null,
      })),
    ],
    source.route.nominalCapacity
  );
  if (capacity.capacityStatus !== "within") {
    return notEligible(
      capacity.issues[0]?.message ?? "This load no longer fits the Trip's confirmed capacity.",
      { capacityStatus: capacity.capacityStatus, issues: capacity.issues }
    );
  }

  return commitTripMembership(tx, actor, {
    trip,
    tripId,
    loadId: input.loadId,
    requestId: input.requestId,
    expectedVersion: input.expectedVersion,
    command: "add_load",
    payloadHash: command.payloadHash,
    existingStops: existingStops.map(({ id, sequence }) => ({ id, sequence })),
    finalStopOrderIds: plan.finalStopIds,
    newStops: plan.newStops,
    movements: plan.movements,
    auditRoute: `/api/trips/${tripId}/opportunities/accept`,
    auditAfter: { sourceFingerprint: input.sourceFingerprint },
    resultDetails: {
      sourceFingerprint: input.sourceFingerprint,
      loadId: input.loadId,
      pickupStopId: plan.newStops[0].id,
      deliveryStopId: plan.newStops[1].id,
    },
  });
}
