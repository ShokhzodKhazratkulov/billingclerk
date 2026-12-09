import { describe, expect, it } from "vitest";
import { tripBuilderCandidatesHref } from "./use-trip-builder";

describe("tripBuilderCandidatesHref", () => {
  it("encodes the exact driver-day and selected rig", () => {
    expect(tripBuilderCandidatesHref({
      driverId: "driver 1",
      pickupDate: "2026-02-13",
      truckId: "truck/1",
      trailerId: "trailer-1",
    })).toBe(
      "/api/trips/builder?driverId=driver+1&pickupDate=2026-02-13&truckId=truck%2F1&trailerId=trailer-1"
    );
  });
});
