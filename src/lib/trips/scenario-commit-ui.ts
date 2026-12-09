import type { TripScenarioRouteResult } from "./scenario-route-contract";

export interface TripScenarioCommitRoadStateInput {
  bookedLoadCount: number;
  hasReviewedScenario: boolean;
  routeFetching: boolean;
  bookedRouteStatus: TripScenarioRouteResult["status"] | null;
}

/**
 * A speculative-only scenario may have a fully routed what-if result while its
 * booked baseline is intentionally absent. Since there is no booked mutation to
 * authorize, that absence must never be presented as a road-analysis override.
 */
export function tripScenarioCommitRoadState(
  input: TripScenarioCommitRoadStateInput
): { hasBookedLoads: boolean; requiresRoadOverride: boolean } {
  const hasBookedLoads = input.bookedLoadCount > 0;
  return {
    hasBookedLoads,
    requiresRoadOverride: hasBookedLoads &&
      input.hasReviewedScenario &&
      !input.routeFetching &&
      input.bookedRouteStatus !== "ready",
  };
}
