import { describe, expect, it } from "vitest";
import { TRIP_STATUSES, type TripStatus } from "./vocabulary";
import {
  TRIP_TRANSITIONS,
  TripTransitionError,
  allowedTripTransitions,
  assertTripTransition,
  canTransitionTrip,
} from "./transitions";

describe("Trip lifecycle transitions", () => {
  it("pins the complete legal transition table", () => {
    expect(TRIP_TRANSITIONS).toEqual({
      Planning: ["Ready", "Cancelled"],
      Ready: ["Planning", "Released", "Cancelled"],
      Released: ["InProgress", "Cancelled"],
      InProgress: ["AllDelivered"],
      AllDelivered: ["Completed"],
      Completed: [],
      Cancelled: [],
    });
  });

  it("accounts for every status in the database vocabulary", () => {
    expect(Object.keys(TRIP_TRANSITIONS).sort()).toEqual([...TRIP_STATUSES].sort());
  });

  it("permits cancellation only while office rollback preserves freight custody", () => {
    for (const status of [
      "Planning",
      "Ready",
      "Released",
    ] satisfies TripStatus[]) {
      expect(canTransitionTrip(status, "Cancelled")).toBe(true);
    }
    expect(canTransitionTrip("InProgress", "Cancelled")).toBe(false);
    expect(canTransitionTrip("AllDelivered", "Cancelled")).toBe(false);
  });

  it("keeps Completed and Cancelled terminal", () => {
    expect(allowedTripTransitions("Completed")).toEqual([]);
    expect(allowedTripTransitions("Cancelled")).toEqual([]);
    for (const target of TRIP_STATUSES) {
      expect(canTransitionTrip("Completed", target)).toBe(false);
      expect(canTransitionTrip("Cancelled", target)).toBe(false);
    }
  });

  it("returns typed errors for a no-op and an illegal skip", () => {
    expect(() => assertTripTransition("Ready", "Ready")).toThrowError(
      expect.objectContaining<Partial<TripTransitionError>>({ code: "same_status" })
    );
    expect(() => assertTripTransition("Planning", "Released")).toThrowError(
      expect.objectContaining<Partial<TripTransitionError>>({ code: "illegal_transition" })
    );
  });
});
