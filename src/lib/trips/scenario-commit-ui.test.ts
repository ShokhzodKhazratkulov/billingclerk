import { describe, expect, it } from "vitest";
import { tripScenarioCommitRoadState } from "./scenario-commit-ui";

describe("tripScenarioCommitRoadState", () => {
  it("does not claim missing road analysis for a candidate-only comparison", () => {
    expect(tripScenarioCommitRoadState({
      bookedLoadCount: 0,
      hasReviewedScenario: true,
      routeFetching: false,
      bookedRouteStatus: null,
    })).toEqual({ hasBookedLoads: false, requiresRoadOverride: false });
  });

  it("requires explicit consent only for a reviewed booked plan without a ready route", () => {
    expect(tripScenarioCommitRoadState({
      bookedLoadCount: 2,
      hasReviewedScenario: true,
      routeFetching: false,
      bookedRouteStatus: "incomplete",
    })).toEqual({ hasBookedLoads: true, requiresRoadOverride: true });
  });

  it("does not expose the override while routing or before preview authority exists", () => {
    expect(tripScenarioCommitRoadState({
      bookedLoadCount: 2,
      hasReviewedScenario: true,
      routeFetching: true,
      bookedRouteStatus: null,
    }).requiresRoadOverride).toBe(false);
    expect(tripScenarioCommitRoadState({
      bookedLoadCount: 2,
      hasReviewedScenario: false,
      routeFetching: false,
      bookedRouteStatus: null,
    }).requiresRoadOverride).toBe(false);
  });

  it("keeps a ready booked route on the normal commit path", () => {
    expect(tripScenarioCommitRoadState({
      bookedLoadCount: 2,
      hasReviewedScenario: true,
      routeFetching: false,
      bookedRouteStatus: "ready",
    })).toEqual({ hasBookedLoads: true, requiresRoadOverride: false });
  });
});
