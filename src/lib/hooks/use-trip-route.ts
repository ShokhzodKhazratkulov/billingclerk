"use client";

import { useEffect, useRef } from "react";
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  TripRouteOptimizationPreview,
  TripRoutePlan,
} from "@/lib/trips/route-plan";
import {
  RequestJsonError,
  requestJson,
} from "./request-json";
import { tripKey, tripRouteKey } from "./trip-keys";

export function tripRouteHref(tripId: string, version: number): string {
  return `/api/trips/${encodeURIComponent(tripId)}/route-plan?version=${version}`;
}

export function requestTripRoutePlan(
  tripId: string,
  version: number,
  signal: AbortSignal
): Promise<TripRoutePlan> {
  return requestJson<TripRoutePlan>(tripRouteHref(tripId, version), { signal });
}

/**
 * An optimistic stop reorder increments the cached Trip version before the
 * server commits it. Route reads stay paused for that window so they cannot
 * cache a false stale-version response for a version that is not committed.
 */
export function tripRouteReadsEnabled(reordersInFlight: number): boolean {
  return reordersInFlight === 0;
}

export class TripRoutePreviewRequestOwner {
  private controller: AbortController | null = null;

  start(): AbortSignal {
    this.controller?.abort();
    this.controller = new AbortController();
    return this.controller.signal;
  }

  finish(signal: AbortSignal): void {
    if (this.controller?.signal === signal) this.controller = null;
  }

  cancel(): void {
    this.controller?.abort();
    this.controller = null;
  }
}

export async function refreshTripAfterStaleRoute(
  queryClient: QueryClient,
  tripId: string,
  error: unknown
): Promise<boolean> {
  if (!(error instanceof RequestJsonError) || error.code !== "TRIP_ROUTE_STALE") {
    return false;
  }
  await queryClient.invalidateQueries({ queryKey: tripKey(tripId), exact: true });
  return true;
}

export function useTripRoute(
  tripId: string,
  version: number,
  sourceFingerprint: string,
  options: { enabled?: boolean } = {}
) {
  const queryClient = useQueryClient();
  return useQuery<TripRoutePlan>({
    queryKey: tripRouteKey(tripId, version, sourceFingerprint),
    queryFn: async ({ signal }) => {
      try {
        return await requestTripRoutePlan(tripId, version, signal);
      } catch (error) {
        await refreshTripAfterStaleRoute(queryClient, tripId, error);
        throw error;
      }
    },
    enabled: options.enabled !== false && Boolean(tripId),
    staleTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
}

export function tripRouteOptimizationHref(
  tripId: string,
  version: number
): string {
  return `/api/trips/${encodeURIComponent(tripId)}/route-optimize?version=${version}`;
}

export function useTripRouteOptimization(tripId: string, version: number) {
  const queryClient = useQueryClient();
  const requestOwnerRef = useRef<TripRoutePreviewRequestOwner | null>(null);
  requestOwnerRef.current ??= new TripRoutePreviewRequestOwner();
  const requestOwner = requestOwnerRef.current;
  useEffect(
    () => () => requestOwner.cancel(),
    [requestOwner, tripId, version]
  );
  return useMutation<TripRouteOptimizationPreview, Error>({
    mutationFn: async () => {
      const signal = requestOwner.start();
      try {
        return await requestJson<TripRouteOptimizationPreview>(
          tripRouteOptimizationHref(tripId, version),
          { signal }
        );
      } catch (error) {
        await refreshTripAfterStaleRoute(queryClient, tripId, error);
        throw error;
      } finally {
        requestOwner.finish(signal);
      }
    },
  });
}
