import "server-only";

import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import type { OrgSession } from "@/lib/require-auth";
import type { TripPlanningCandidateSelection } from "./contract";
import { hashTripCommandIntent, type TripWriteFailure } from "./command-store";
import {
  storeTripPlanningCandidateCommand,
  takeTripPlanningCandidateLock,
} from "./planning-candidate-command";

interface PreparedCandidateSelection extends TripPlanningCandidateSelection {
  tripId: null;
}

export type PreparedCandidateSelections = {
  ok: true;
  selections: PreparedCandidateSelection[];
};

export async function prepareTripPlanningCandidateSelections(
  tx: Prisma.TransactionClient,
  orgId: string,
  selections: readonly TripPlanningCandidateSelection[]
): Promise<PreparedCandidateSelections | TripWriteFailure> {
  if (selections.length === 0) return { ok: true, selections: [] };
  for (const candidateId of selections.map(({ id }) => id).sort()) {
    await takeTripPlanningCandidateLock(tx, orgId, candidateId);
  }
  const rows = await tx.tripPlanningCandidate.findMany({
    where: { orgId, id: { in: selections.map(({ id }) => id) } },
    select: { id: true, status: true, version: true, tripId: true },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const prepared: PreparedCandidateSelection[] = [];
  for (const selection of selections) {
    const row = byId.get(selection.id);
    if (!row) {
      return {
        ok: false,
        code: "planning_candidate_not_found",
        message: "A selected planning candidate is no longer available.",
      };
    }
    if (row.status !== "Active") {
      return {
        ok: false,
        code: "planning_candidate_not_active",
        message: "A selected planning candidate is no longer active.",
      };
    }
    if (row.version !== selection.expectedVersion) {
      return {
        ok: false,
        code: "planning_candidate_stale",
        message: "A selected planning candidate changed. Refresh the plan before creating the Trip.",
        currentVersion: row.version,
      };
    }
    if (row.tripId !== null) {
      return {
        ok: false,
        code: "planning_candidate_already_attached",
        message: "A selected planning candidate already belongs to another Trip.",
      };
    }
    prepared.push({ ...selection, tripId: null });
  }
  return { ok: true, selections: prepared };
}

export async function attachPreparedTripPlanningCandidates(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  input: {
    tripId: string;
    tripRequestId: string;
    route: string;
    prepared: PreparedCandidateSelections;
  }
): Promise<void> {
  for (const selection of input.prepared.selections) {
    const versionAfter = selection.expectedVersion + 1;
    const updated = await tx.tripPlanningCandidate.updateMany({
      where: {
        orgId: actor.orgId,
        id: selection.id,
        status: "Active",
        version: selection.expectedVersion,
        tripId: null,
      },
      data: {
        tripId: input.tripId,
        updatedByUserId: actor.userId,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) {
      throw new Error("Planning candidate changed after its transaction lock was acquired");
    }
    const requestId = `trip-create:${hashTripCommandIntent(
      "planning_candidate.attach_via_trip_create.request",
      input.tripId,
      { tripRequestId: input.tripRequestId, candidateId: selection.id }
    )}`;
    const payloadHash = hashTripCommandIntent(
      "trip_planning_candidate.attach",
      selection.id,
      {
        expectedVersion: selection.expectedVersion,
        tripId: input.tripId,
        source: "trip_create",
      }
    );
    await storeTripPlanningCandidateCommand(tx, {
      orgId: actor.orgId,
      requestId,
      command: "attach",
      actorUserId: actor.userId,
      expectedVersion: selection.expectedVersion,
      payloadHash,
      receipt: {
        candidateId: selection.id,
        status: "Active",
        version: versionAfter,
        tripId: input.tripId,
        effect: "attached",
      },
    });
    await logActionCritical(actor, {
      action: "trip.planning_candidate.attach_on_create",
      entityType: "TripPlanningCandidate",
      entityId: selection.id,
      changes: {
        before: { version: selection.expectedVersion, tripId: null },
        after: { version: versionAfter, tripId: input.tripId },
      },
      route: input.route,
    }, tx);
  }
}
