"use client";

import { useQuery } from "@tanstack/react-query";
import type {
  TripScenarioRouteInput,
  TripScenarioRouteResponse,
} from "@/lib/trips/scenario-route-contract";
import { requestJson } from "./request-json";
import { tripScenarioRouteKey } from "./trip-keys";

/**
 * Paid Mapbox work starts only after a server-reviewed scenario exists. Query
 * cancellation is forwarded all the way to Mapbox when the dispatcher changes
 * freight or closes the planner.
 */
export function useTripScenarioRoute(input: TripScenarioRouteInput | null) {
  return useQuery<TripScenarioRouteResponse>({
    queryKey: [...tripScenarioRouteKey, input],
    queryFn: ({ signal }) => requestJson<TripScenarioRouteResponse>(
      "/api/trips/scenarios/route",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        signal,
      }
    ),
    enabled: input != null,
    staleTime: Infinity,
    // Mapbox work is paid and must follow an explicit dispatcher decision.
    // Input/fingerprint changes and the visible Retry action are the only
    // reroute triggers; remount/focus/reconnect must not spend provider quota.
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
}
