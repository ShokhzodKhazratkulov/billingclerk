"use client";

import { useQuery } from "@tanstack/react-query";
import type {
  TripScenarioPreview,
  TripScenarioPreviewInput,
} from "@/lib/trips/scenario-contract";
import { requestJson } from "./request-json";
import { tripScenarioPreviewKey } from "./trip-keys";

/**
 * A scenario preview is a read even though its bounded payload is sent with
 * POST. TanStack owns cancellation so changing freight or closing the planner
 * aborts stale Mapbox/DB work instead of racing a newer selection.
 */
export function useTripScenarioPreview(
  input: TripScenarioPreviewInput | null
) {
  return useQuery<TripScenarioPreview>({
    queryKey: [...tripScenarioPreviewKey, input],
    queryFn: ({ signal }) => requestJson<TripScenarioPreview>(
      "/api/trips/scenarios/preview",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        signal,
      }
    ),
    enabled: input != null,
    staleTime: 15_000,
  });
}
