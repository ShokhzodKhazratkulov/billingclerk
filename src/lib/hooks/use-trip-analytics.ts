"use client";

import { useQuery } from "@tanstack/react-query";
import type { TripAnalyticsSummary } from "@/lib/trips/analytics";
import type { TripListQuery } from "@/lib/trips/contract";
import { requestJson } from "./request-json";
import { tripsKey } from "./trip-keys";

export function tripAnalyticsHref(filters: TripListQuery): string {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.driverId) params.set("driverId", filters.driverId);
  if (filters.plannedFrom) params.set("plannedFrom", filters.plannedFrom);
  if (filters.plannedTo) params.set("plannedTo", filters.plannedTo);
  const query = params.toString();
  return query ? `/api/trips/analytics?${query}` : "/api/trips/analytics";
}

export function useTripAnalytics(filters: TripListQuery = {}, enabled = true) {
  return useQuery<TripAnalyticsSummary>({
    queryKey: [...tripsKey, "analytics", filters],
    queryFn: () => requestJson<TripAnalyticsSummary>(tripAnalyticsHref(filters)),
    enabled,
  });
}
