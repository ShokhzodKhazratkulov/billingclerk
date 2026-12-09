"use client";

import { useQuery } from "@tanstack/react-query";
import type { TripDetail } from "@/lib/trips/types";
import { requestJson } from "./request-json";
import { tripKey } from "./trip-keys";

export function useTrip(id: string | null) {
  return useQuery<TripDetail>({
    queryKey: tripKey(id ?? ""),
    queryFn: () => requestJson<TripDetail>(`/api/trips/${encodeURIComponent(id ?? "")}`),
    enabled: Boolean(id),
  });
}
