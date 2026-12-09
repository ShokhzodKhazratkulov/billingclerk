import { describe, expect, it } from "vitest";
import { tripScenarioRouteSchema } from "./scenario-route-contract";

const VALID = {
  scenarioFingerprint: "a".repeat(64),
  scenario: {
    driverId: "driver-1",
    pickupDate: "2026-08-24",
    truckId: null,
    trailerId: null,
    loadIds: ["load-1"],
    candidates: [],
  },
};

describe("paid Trip scenario route contract", () => {
  it("requires an exact lower-case SHA-256 preview fingerprint", () => {
    expect(tripScenarioRouteSchema.safeParse(VALID).success).toBe(true);
    expect(tripScenarioRouteSchema.safeParse({
      ...VALID,
      scenarioFingerprint: "A".repeat(64),
    }).success).toBe(false);
    expect(tripScenarioRouteSchema.safeParse({
      ...VALID,
      scenarioFingerprint: "a".repeat(63),
    }).success).toBe(false);
  });

  it("inherits strict scenario bounds and refuses caller-owned organization data", () => {
    expect(tripScenarioRouteSchema.safeParse({ ...VALID, orgId: "org-b" }).success)
      .toBe(false);
    expect(tripScenarioRouteSchema.safeParse({
      ...VALID,
      scenario: { ...VALID.scenario, orgId: "org-b" },
    }).success).toBe(false);
    expect(tripScenarioRouteSchema.safeParse({
      ...VALID,
      scenario: { ...VALID.scenario, loadIds: [] },
    }).success).toBe(false);
  });
});
