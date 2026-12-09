import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

vi.mock("server-only", () => ({}));

import type { TripExperienceBatchInput } from "./experience-contract";
import {
  recordTripExperienceEventsTx,
  TripExperienceWriteError,
} from "./experience-server";

const ACTOR = { orgId: "org-a", userId: "user-1" };
const INPUT: TripExperienceBatchInput = {
  events: [
    {
      eventId: "00000000-0000-4000-8000-000000000001",
      sessionId: "00000000-0000-4000-8000-000000000002",
      tripId: "trip-1",
      eventName: "scenario_preview_completed",
      resultCode: "succeeded",
      durationMs: 125,
      loadCount: 2,
      candidateCount: 1,
      stopCount: 6,
    },
  ],
};

function fakeTx(options: { visibleTripIds?: string[]; inserted?: number } = {}) {
  const tripFindMany = vi.fn().mockResolvedValue(
    (options.visibleTripIds ?? ["trip-1"]).map((id) => ({ id }))
  );
  const createMany = vi.fn().mockResolvedValue({
    count: options.inserted ?? INPUT.events.length,
  });
  return {
    tx: {
      trip: { findMany: tripFindMany },
      tripExperienceEvent: { createMany },
    } as unknown as Prisma.TransactionClient,
    tripFindMany,
    createMany,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("recordTripExperienceEventsTx", () => {
  it("validates Trip references in the actor organization before appending", async () => {
    const { tx, tripFindMany, createMany } = fakeTx();

    await expect(
      recordTripExperienceEventsTx(tx, ACTOR, INPUT)
    ).resolves.toEqual({
      acceptedCount: 1,
      recordedCount: 1,
      duplicateCount: 0,
    });
    expect(tripFindMany).toHaveBeenCalledWith({
      where: { orgId: "org-a", id: { in: ["trip-1"] } },
      select: { id: true },
    });
    expect(createMany).toHaveBeenCalledWith({
      data: [
        {
          orgId: "org-a",
          userId: "user-1",
          ...INPUT.events[0],
        },
      ],
      skipDuplicates: true,
    });
  });

  it("reports an exact retry as a duplicate rather than a second row", async () => {
    const { tx } = fakeTx({ inserted: 0 });

    await expect(
      recordTripExperienceEventsTx(tx, ACTOR, INPUT)
    ).resolves.toEqual({
      acceptedCount: 1,
      recordedCount: 0,
      duplicateCount: 1,
    });
  });

  it("fails closed before writing when any Trip is absent or cross-tenant", async () => {
    const { tx, createMany } = fakeTx({ visibleTripIds: [] });

    await expect(recordTripExperienceEventsTx(tx, ACTOR, INPUT)).rejects.toEqual(
      expect.objectContaining({
        name: "TripExperienceWriteError",
        code: "trip_unavailable",
      } satisfies Partial<TripExperienceWriteError>)
    );
    expect(createMany).not.toHaveBeenCalled();
  });

  it("deduplicates Trip validation and skips the query for null references", async () => {
    const duplicateTripInput: TripExperienceBatchInput = {
      events: [
        INPUT.events[0],
        {
          ...INPUT.events[0],
          eventId: "00000000-0000-4000-8000-000000000003",
        },
      ],
    };
    const withTrip = fakeTx({ inserted: 2 });
    await recordTripExperienceEventsTx(withTrip.tx, ACTOR, duplicateTripInput);
    expect(withTrip.tripFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orgId: "org-a", id: { in: ["trip-1"] } },
      })
    );

    const withoutTrip = fakeTx();
    await recordTripExperienceEventsTx(withoutTrip.tx, ACTOR, {
      events: [{ ...INPUT.events[0], tripId: null }],
    });
    expect(withoutTrip.tripFindMany).not.toHaveBeenCalled();
  });
});
