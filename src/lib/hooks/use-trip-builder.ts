"use client";

import { useQuery } from "@tanstack/react-query";
import type { TripBuilderQuery } from "@/lib/trips/contract";
import type { TripBuilderCandidatesResponse } from "@/lib/trips/types";
import { requestJson } from "./request-json";
import { tripBuilderCandidatesKey } from "./trip-keys";

export function tripBuilderCandidatesHref(query: TripBuilderQuery): string {
  const params = new URLSearchParams({
    driverId: query.driverId,
    pickupDate: query.pickupDate,
  });
  if (query.truckId) params.set("truckId", query.truckId);
  if (query.trailerId) params.set("trailerId", query.trailerId);
  return `/api/trips/builder?${params.toString()}`;
}

export function useTripBuilderCandidates(query: TripBuilderQuery | null) {
  return useQuery<TripBuilderCandidatesResponse>({
    queryKey: [...tripBuilderCandidatesKey, query],
    queryFn: () => requestJson<TripBuilderCandidatesResponse>(tripBuilderCandidatesHref(query!)),
    enabled: query != null,
  });
}
