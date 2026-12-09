import { describe, expect, it } from "vitest";
import {
  tripAssignmentReadsEnabled,
  tripAssignmentRecommendationsKey,
} from "./use-trip-assignment-recommendations";

describe("Trip assignment recommendation query authority", () => {
  it("keys recommendations by the exact Trip version", () => {
    expect(tripAssignmentRecommendationsKey("trip-1", 4)).toEqual([
      "trip-assignment-recommendations",
      "trip-1",
      4,
    ]);
  });

  it("pauses reads while an optimistic stop reorder is in flight", () => {
    expect(tripAssignmentReadsEnabled(0)).toBe(true);
    expect(tripAssignmentReadsEnabled(1)).toBe(false);
    expect(tripAssignmentReadsEnabled(2)).toBe(false);
  });
});
