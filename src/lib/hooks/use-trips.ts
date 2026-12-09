"use client";

import { useQuery } from "@tanstack/react-query";
import type { TripListQuery } from "@/lib/trips/contract";
import type { TripListItem } from "@/lib/trips/types";
import { requestJson } from "./request-json";
import { tripsKey } from "./trip-keys";

export function tripListHref(filters: TripListQuery): string {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.driverId) params.set("driverId", filters.driverId);
  if (filters.plannedFrom) params.set("plannedFrom", filters.plannedFrom);
  if (filters.plannedTo) params.set("plannedTo", filters.plannedTo);
  const query = params.toString();
  return query ? `/api/trips?${query}` : "/api/trips";
}

export function useTrips(
  filters: TripListQuery = {},
  options?: { enabled?: boolean }
) {
  return useQuery<TripListItem[]>({
    queryKey: [...tripsKey, filters],
    queryFn: () => requestJson<TripListItem[]>(tripListHref(filters)),
    enabled: options?.enabled ?? true,
  });
}
