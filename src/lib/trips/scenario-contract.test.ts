import { describe, expect, it } from "vitest";
import {
  MAX_TRIP_SCENARIO_CANDIDATES,
  tripScenarioPreviewSchema,
  type TripScenarioCandidateInput,
} from "./scenario-contract";

function candidate(index = 1): TripScenarioCandidateInput {
  return {
    candidateId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    label: `Board lead ${index}`,
    pickup: {
      name: "Detroit, MI",
      address: null,
      locationType: null,
      latitude: 42.3314,
      longitude: -83.0458,
      storage: "temporary",
      receipt: "pickup-receipt",
    },
    delivery: {
      name: "Cleveland, OH",
      address: null,
      locationType: null,
      latitude: 41.4993,
      longitude: -81.6944,
      storage: "temporary",
      receipt: "delivery-receipt",
    },
    vehicleCount: 2,
    provisionalGrossCents: 85_000,
  };
}

function request() {
  return {
    driverId: "driver-1",
    pickupDate: "2026-08-24",
    truckId: null,
    trailerId: "trailer-1",
    loadIds: ["load-1"],
    candidates: [candidate()],
  };
}

describe("Trip scenario preview contract", () => {
  it("accepts selected booked loads plus bounded request-scoped candidates", () => {
    const parsed = tripScenarioPreviewSchema.parse({
      ...request(),
      candidates: [{ ...candidate(), label: "  Board lead 1  " }],
    });
    expect(parsed.loadIds).toEqual(["load-1"]);
    expect(parsed.candidates[0].label).toBe("Board lead 1");
    expect(parsed.candidates[0].provisionalGrossCents).toBe(85_000);
  });

  it("allows candidate-only and booked-only scenarios but refuses an empty one", () => {
    expect(tripScenarioPreviewSchema.safeParse({
      ...request(),
      loadIds: [],
    }).success).toBe(true);
    expect(tripScenarioPreviewSchema.safeParse({
      ...request(),
      candidates: [],
    }).success).toBe(true);
    expect(tripScenarioPreviewSchema.safeParse({
      ...request(),
      loadIds: [],
      candidates: [],
    }).success).toBe(false);
  });

  it("refuses duplicate identities, half-coordinates, unknown fields, and invalid cents", () => {
    expect(tripScenarioPreviewSchema.safeParse({
      ...request(),
      loadIds: ["load-1", "load-1"],
    }).success).toBe(false);
    expect(tripScenarioPreviewSchema.safeParse({
      ...request(),
      candidates: [candidate(), candidate()],
    }).success).toBe(false);
    expect(tripScenarioPreviewSchema.safeParse({
      ...request(),
      candidates: [{
        ...candidate(),
        pickup: { ...candidate().pickup, longitude: null },
      }],
    }).success).toBe(false);
    expect(tripScenarioPreviewSchema.safeParse({
      ...request(),
      candidates: [{ ...candidate(), provisionalGrossCents: -1 }],
    }).success).toBe(false);
    expect(tripScenarioPreviewSchema.safeParse({ ...request(), orgId: "org-b" }).success).toBe(false);
  });

  it("caps candidates and vehicles before the planner allocates synthetic movements", () => {
    expect(tripScenarioPreviewSchema.safeParse({
      ...request(),
      loadIds: [],
      candidates: Array.from(
        { length: MAX_TRIP_SCENARIO_CANDIDATES + 1 },
        (_, index) => candidate(index + 1)
      ),
    }).success).toBe(false);
    expect(tripScenarioPreviewSchema.safeParse({
      ...request(),
      candidates: [{ ...candidate(), vehicleCount: 13 }],
    }).success).toBe(false);
  });
});
