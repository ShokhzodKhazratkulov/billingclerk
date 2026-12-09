"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import type { TripMutationResponse } from "@/lib/trips/types";
import type { TripOpportunityAcceptInput } from "@/lib/trips/opportunity-accept-contract";
import type { TripOpportunityResponse } from "@/lib/trips/opportunity-contract";
import { requestJson } from "./request-json";
import {
  invalidatePaidTripQuery,
  invalidateTripCaches,
  tripKey,
  tripOpportunitiesKeyRoot,
} from "./trip-keys";

export function tripOpportunitiesKey(tripId: string, version: number) {
  return [...tripOpportunitiesKeyRoot, tripId, version] as const;
}

/** Paid provider work is opt-in: opening a Trip does not silently spend. */
export function useTripOpportunities(
  tripId: string,
  version: number,
  enabled: boolean
) {
  return useQuery<TripOpportunityResponse>({
    queryKey: tripOpportunitiesKey(tripId, version),
    queryFn: ({ signal }) => requestJson<TripOpportunityResponse>(
      `/api/trips/${encodeURIComponent(tripId)}/opportunities?version=${version}`,
      { signal }
    ),
    enabled,
    staleTime: Infinity,
    retry: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/** Accept only the exact source snapshot the dispatcher reviewed. */
export function useAcceptTripOpportunity(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation<TripMutationResponse, Error, TripOpportunityAcceptInput>({
    mutationKey: ["trip-write", tripId, "accept-opportunity"],
    scope: { id: `trip-${tripId}-writes` },
    mutationFn: (input) => requestJson<TripMutationResponse>(
      `/api/trips/${encodeURIComponent(tripId)}/opportunities/accept`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }
    ),
    onSuccess: async () => {
      await invalidateTripCaches(queryClient);
      toast.success("Load, reviewed stops, and vehicle movements added to the Trip.");
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: tripKey(tripId) });
      void invalidatePaidTripQuery(queryClient, tripOpportunitiesKeyRoot);
      toast.error(error.message);
    },
  });
}
