"use client";

import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import type {
  TripPlanningCandidateCreateInput,
  TripPlanningCandidateListResponse,
  TripPlanningCandidateMutationInput,
  TripPlanningCandidateReceipt,
} from "@/lib/trips/planning-candidate-contract";
import { requestJson } from "./request-json";
import {
  invalidateTripCaches,
  tripPlanningCandidatesKeyRoot,
} from "./trip-keys";

export interface TripPlanningCandidateFilters {
  scope: "all" | "unassigned" | "trip";
  tripId?: string;
  status?: "Active" | "Dismissed";
  limit?: number;
}

export const tripPlanningCandidatesKey = (filters: TripPlanningCandidateFilters) =>
  [...tripPlanningCandidatesKeyRoot, filters] as const;

export function tripPlanningCandidatesUrl(
  filters: TripPlanningCandidateFilters,
  cursor: string | null
): string {
  const params = new URLSearchParams({
    scope: filters.scope,
    status: filters.status ?? "Active",
    limit: String(filters.limit ?? 50),
  });
  if (filters.tripId) params.set("tripId", filters.tripId);
  if (cursor) params.set("cursor", cursor);
  return `/api/trips/planning-candidates?${params.toString()}`;
}

export function useTripPlanningCandidates(
  filters: TripPlanningCandidateFilters,
  enabled = true
) {
  return useInfiniteQuery<TripPlanningCandidateListResponse>({
    queryKey: tripPlanningCandidatesKey(filters),
    queryFn: ({ pageParam, signal }) => requestJson<TripPlanningCandidateListResponse>(
      tripPlanningCandidatesUrl(filters, pageParam as string | null),
      { signal }
    ),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled,
    staleTime: 15_000,
  });
}

function useCandidateWriteRefresh() {
  const queryClient = useQueryClient();
  return async () => {
    await invalidateTripCaches(queryClient);
  };
}

export function useCreateTripPlanningCandidate() {
  const refresh = useCandidateWriteRefresh();
  return useMutation<
    TripPlanningCandidateReceipt,
    Error,
    TripPlanningCandidateCreateInput
  >({
    scope: { id: "trip-planning-candidate-writes" },
    mutationFn: (input) => requestJson<TripPlanningCandidateReceipt>(
      "/api/trips/planning-candidates",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }
    ),
    onSuccess: async () => {
      await refresh();
      toast.success("Planning candidate saved.");
    },
    onError: (error) => toast.error(error.message),
  });
}

export function useMutateTripPlanningCandidate() {
  const refresh = useCandidateWriteRefresh();
  return useMutation<
    TripPlanningCandidateReceipt,
    Error,
    { candidateId: string; input: TripPlanningCandidateMutationInput }
  >({
    scope: { id: "trip-planning-candidate-writes" },
    mutationFn: ({ candidateId, input }) => requestJson<TripPlanningCandidateReceipt>(
        `/api/trips/planning-candidates/${encodeURIComponent(candidateId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        }
      ),
    onSuccess: async () => {
      await refresh();
    },
    onError: (error) => toast.error(error.message),
  });
}
