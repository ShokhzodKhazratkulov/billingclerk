import "server-only";

import type { Prisma } from "@prisma/client";
import type {
  TripExperienceBatchInput,
  TripExperienceBatchReceipt,
} from "./experience-contract";

export class TripExperienceWriteError extends Error {
  constructor(
    readonly code: "trip_unavailable",
    message: string
  ) {
    super(message);
    this.name = "TripExperienceWriteError";
  }
}

/**
 * Append one bounded batch. Organization and user identity are trusted server
 * inputs; createMany's tenant event key makes an exact retry a no-op.
 */
export async function recordTripExperienceEventsTx(
  tx: Prisma.TransactionClient,
  actor: { orgId: string; userId: string },
  input: TripExperienceBatchInput
): Promise<TripExperienceBatchReceipt> {
  const tripIds = [
    ...new Set(input.events.flatMap(({ tripId }) => (tripId ? [tripId] : []))),
  ];
  if (tripIds.length > 0) {
    const visibleTrips = await tx.trip.findMany({
      where: { orgId: actor.orgId, id: { in: tripIds } },
      select: { id: true },
    });
    if (visibleTrips.length !== tripIds.length) {
      throw new TripExperienceWriteError(
        "trip_unavailable",
        "A referenced Trip is unavailable in this organization."
      );
    }
  }

  const inserted = await tx.tripExperienceEvent.createMany({
    data: input.events.map((event) => ({
      orgId: actor.orgId,
      userId: actor.userId,
      eventId: event.eventId,
      sessionId: event.sessionId,
      tripId: event.tripId,
      eventName: event.eventName,
      resultCode: event.resultCode,
      durationMs: event.durationMs,
      loadCount: event.loadCount,
      candidateCount: event.candidateCount,
      stopCount: event.stopCount,
    })),
    skipDuplicates: true,
  });
  return {
    acceptedCount: input.events.length,
    recordedCount: inserted.count,
    duplicateCount: input.events.length - inserted.count,
  };
}
