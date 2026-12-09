import { describe, expect, it } from "vitest";
import {
  MAX_TRIP_EXPERIENCE_BATCH,
  MAX_TRIP_EXPERIENCE_CANDIDATES,
  MAX_TRIP_EXPERIENCE_COUNT,
  MAX_TRIP_EXPERIENCE_DURATION_MS,
  TRIP_EXPERIENCE_RESULTS_BY_EVENT,
  tripExperienceBatchSchema,
  tripExperienceEventSchema,
  type TripExperienceEventInput,
} from "./experience-contract";

const EVENT_ID = "00000000-0000-4000-8000-000000000001";
const SESSION_ID = "00000000-0000-4000-8000-000000000002";

function event(
  overrides: Partial<TripExperienceEventInput> = {}
): TripExperienceEventInput {
  return {
    eventId: EVENT_ID,
    sessionId: SESSION_ID,
    tripId: "trip-1",
    eventName: "scenario_preview_completed",
    resultCode: "succeeded",
    durationMs: 125,
    loadCount: 2,
    candidateCount: 1,
    stopCount: 6,
    ...overrides,
  };
}

function uuid(index: number): string {
  return `00000000-0000-4000-8000-${index.toString().padStart(12, "0")}`;
}

describe("Trip experience telemetry contract", () => {
  it("defaults every optional business reference and measurement to null", () => {
    expect(
      tripExperienceEventSchema.parse({
        eventId: EVENT_ID,
        eventName: "workspace_opened",
        resultCode: "shown",
      })
    ).toEqual({
      eventId: EVENT_ID,
      sessionId: null,
      tripId: null,
      eventName: "workspace_opened",
      resultCode: "shown",
      durationMs: null,
      loadCount: null,
      candidateCount: null,
      stopCount: null,
    });
  });

  it("accepts every closed event/result pair and rejects mismatches", () => {
    for (const [eventName, resultCodes] of Object.entries(
      TRIP_EXPERIENCE_RESULTS_BY_EVENT
    )) {
      for (const resultCode of resultCodes) {
        expect(
          tripExperienceEventSchema.safeParse({
            eventId: EVENT_ID,
            eventName,
            resultCode,
          }).success
        ).toBe(true);
      }
    }

    const mismatch = tripExperienceEventSchema.safeParse({
      eventId: EVENT_ID,
      eventName: "workspace_opened",
      resultCode: "failed",
    });
    expect(mismatch.success).toBe(false);
    if (!mismatch.success) {
      expect(mismatch.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: ["resultCode"] }),
        ])
      );
    }
  });

  it.each([
    "orgId",
    "userId",
    "metadata",
    "message",
    "label",
    "address",
    "latitude",
    "longitude",
    "customerName",
    "driverName",
    "vin",
  ])("rejects the forbidden client field %s", (field) => {
    expect(
      tripExperienceEventSchema.safeParse({
        ...event(),
        [field]: "must-not-cross-the-boundary",
      }).success
    ).toBe(false);
  });

  it("bounds duration and every count without manufacturing zero", () => {
    expect(
      tripExperienceEventSchema.safeParse(
        event({ durationMs: MAX_TRIP_EXPERIENCE_DURATION_MS + 1 })
      ).success
    ).toBe(false);
    expect(
      tripExperienceEventSchema.safeParse(
        event({ loadCount: MAX_TRIP_EXPERIENCE_COUNT + 1 })
      ).success
    ).toBe(false);
    expect(
      tripExperienceEventSchema.safeParse(
        event({ candidateCount: MAX_TRIP_EXPERIENCE_CANDIDATES + 1 })
      ).success
    ).toBe(false);
    expect(
      tripExperienceEventSchema.safeParse(event({ stopCount: -1 })).success
    ).toBe(false);
    expect(
      tripExperienceEventSchema.parse(event({ durationMs: null })).durationMs
    ).toBeNull();
  });

  it("accepts at most 25 events and refuses duplicate batch event ids", () => {
    const maximum = Array.from(
      { length: MAX_TRIP_EXPERIENCE_BATCH },
      (_, index) => event({ eventId: uuid(index + 1) })
    );
    expect(tripExperienceBatchSchema.parse({ events: maximum }).events).toHaveLength(25);
    expect(
      tripExperienceBatchSchema.safeParse({
        events: [...maximum, event({ eventId: uuid(26) })],
      }).success
    ).toBe(false);
    expect(
      tripExperienceBatchSchema.safeParse({
        events: [event(), event()],
      }).success
    ).toBe(false);
  });

  it("requires UUID-shaped event/session ids and an opaque nonblank Trip id", () => {
    expect(
      tripExperienceEventSchema.safeParse(event({ eventId: "event-1" })).success
    ).toBe(false);
    expect(
      tripExperienceEventSchema.safeParse(event({ sessionId: "session-1" })).success
    ).toBe(false);
    expect(
      tripExperienceEventSchema.safeParse(event({ tripId: "  " })).success
    ).toBe(false);
  });
});
