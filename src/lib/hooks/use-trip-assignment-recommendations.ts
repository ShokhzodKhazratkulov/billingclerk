"use client";

import { useQuery } from "@tanstack/react-query";
import type { TripAssignmentRecommendationsResponse } from "@/lib/trips/assignment-recommendation-contract";
import { requestJson } from "./request-json";
import { tripAssignmentRecommendationsKeyRoot } from "./trip-keys";

export function tripAssignmentRecommendationsKey(tripId: string, version: number) {
  return [...tripAssignmentRecommendationsKeyRoot, tripId, version] as const;
}

/** Optimistic stop reorders temporarily expose a version the server has not
 * committed yet. Do not turn that local projection into a guaranteed 409. */
export function tripAssignmentReadsEnabled(reordersInFlight: number): boolean {
  return reordersInFlight === 0;
}

export function useTripAssignmentRecommendations(
  tripId: string,
  version: number,
  enabled: boolean
) {
  return useQuery<TripAssignmentRecommendationsResponse>({
    queryKey: tripAssignmentRecommendationsKey(tripId, version),
    queryFn: ({ signal }) => requestJson<TripAssignmentRecommendationsResponse>(
      `/api/trips/${encodeURIComponent(tripId)}/assignment-recommendations?version=${version}`,
      { signal }
    ),
    enabled,
    staleTime: 30_000,
  });
}
