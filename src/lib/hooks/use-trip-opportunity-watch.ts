"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import type {
  TripOpportunityAlertActionInput,
  TripOpportunityAlertActionReceipt,
  TripOpportunityAlertAcceptInput,
  TripOpportunityAlertAcceptReceipt,
  TripOpportunityAlertListResponse,
  TripOpportunityWatchDisableInput,
  TripOpportunityWatchPutInput,
  TripOpportunityWatchView,
} from "@/lib/trips/opportunity-watch-contract";
import { requestJson } from "./request-json";
import {
  invalidateTripCaches,
  tripOpportunityAlertsKeyRoot,
  tripOpportunityWatchKeyRoot,
} from "./trip-keys";

export const tripOpportunityWatchKey = (tripId: string) =>
  [...tripOpportunityWatchKeyRoot, tripId] as const;

export const tripOpportunityAlertsKey = (tripId: string, limit?: number) =>
  limit == null
    ? [...tripOpportunityAlertsKeyRoot, tripId] as const
    : [...tripOpportunityAlertsKeyRoot, tripId, limit] as const;

async function invalidateWatchState(
  queryClient: ReturnType<typeof useQueryClient>,
  tripId: string
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: tripOpportunityWatchKey(tripId) }),
    queryClient.invalidateQueries({ queryKey: tripOpportunityAlertsKey(tripId) }),
  ]);
}

export function useTripOpportunityWatch(tripId: string, enabled: boolean) {
  return useQuery<{ watch: TripOpportunityWatchView | null }>({
    queryKey: tripOpportunityWatchKey(tripId),
    queryFn: ({ signal }) => requestJson<{ watch: TripOpportunityWatchView | null }>(
      `/api/trips/${encodeURIComponent(tripId)}/opportunity-watch`,
      { signal }
    ),
    enabled,
    staleTime: 30_000,
  });
}

export function useSaveTripOpportunityWatch(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation<TripOpportunityWatchView, Error, TripOpportunityWatchPutInput>({
    mutationKey: ["trip-opportunity-watch", tripId, "save"],
    scope: { id: `trip-${tripId}-writes` },
    mutationFn: (input) => requestJson<TripOpportunityWatchView>(
      `/api/trips/${encodeURIComponent(tripId)}/opportunity-watch`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }
    ),
    onSuccess: async () => {
      await invalidateWatchState(queryClient, tripId);
      toast.success("Auto-find is on. New matches will appear in Haulspan.");
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: tripOpportunityWatchKey(tripId) });
      toast.error(error.message);
    },
  });
}

export function useDisableTripOpportunityWatch(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation<TripOpportunityWatchView, Error, TripOpportunityWatchDisableInput>({
    mutationKey: ["trip-opportunity-watch", tripId, "disable"],
    scope: { id: `trip-${tripId}-writes` },
    mutationFn: (input) => requestJson<TripOpportunityWatchView>(
      `/api/trips/${encodeURIComponent(tripId)}/opportunity-watch`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }
    ),
    onSuccess: async () => {
      await invalidateWatchState(queryClient, tripId);
      toast.success("Auto-find is off for this Trip.");
    },
    onError: (error) => toast.error(error.message),
  });
}

export function useTripOpportunityAlerts(
  tripId: string,
  enabled: boolean,
  limit = 12
) {
  return useQuery<TripOpportunityAlertListResponse>({
    queryKey: tripOpportunityAlertsKey(tripId, limit),
    queryFn: ({ signal }) => requestJson<TripOpportunityAlertListResponse>(
      `/api/trips/opportunity-alerts?tripId=${encodeURIComponent(tripId)}&limit=${limit}`,
      { signal }
    ),
    enabled,
    staleTime: 30_000,
  });
}

function useAlertAction(path: "view" | "dismiss", tripId: string) {
  const queryClient = useQueryClient();
  return useMutation<
    TripOpportunityAlertActionReceipt,
    Error,
    { alertId: string; input: TripOpportunityAlertActionInput }
  >({
    mutationKey: ["trip-opportunity-alert", tripId, path],
    scope: { id: `trip-${tripId}-writes` },
    mutationFn: ({ alertId, input }) =>
      requestJson<TripOpportunityAlertActionReceipt>(
        `/api/trips/opportunity-alerts/${encodeURIComponent(alertId)}/${path}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        }
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: tripOpportunityAlertsKey(tripId) });
      if (path === "dismiss") toast.success("Suggestion dismissed.");
    },
    onError: (error) => toast.error(error.message),
  });
}

export function useViewTripOpportunityAlert(tripId: string) {
  return useAlertAction("view", tripId);
}

export function useDismissTripOpportunityAlert(tripId: string) {
  return useAlertAction("dismiss", tripId);
}

export function useAcceptTripOpportunityAlert(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation<
    TripOpportunityAlertAcceptReceipt,
    Error,
    { alertId: string; input: TripOpportunityAlertAcceptInput }
  >({
    mutationKey: ["trip-opportunity-alert", tripId, "accept"],
    scope: { id: `trip-${tripId}-writes` },
    mutationFn: ({ alertId, input }) =>
      requestJson<TripOpportunityAlertAcceptReceipt>(
        `/api/trips/opportunity-alerts/${encodeURIComponent(alertId)}/accept`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        }
      ),
    onSuccess: async () => {
      await invalidateTripCaches(queryClient);
      toast.success("Load, stops, and vehicle movements added to the Trip.");
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: tripOpportunityAlertsKey(tripId) });
      toast.error(error.message);
    },
  });
}
