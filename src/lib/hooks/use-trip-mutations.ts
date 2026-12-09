"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import { analyzeTripCapacity } from "@/lib/trips/capacity";
import type {
  CreateTripWireInput,
  TripAmendInput,
  TripAssignment,
  TripBuilderCreateInput,
  TripCancelInput,
  TripCompleteInput,
  TripExecutionInput,
  TripLoadMutation,
  TripPlanUpdateInput,
  TripReadyInput,
  TripReleaseInput,
  TripStopReorder,
} from "@/lib/trips/contract";
import type { TripDetail, TripMutationResponse } from "@/lib/trips/types";
import { requestJson } from "./request-json";
import {
  invalidateTripCaches,
  tripAssignmentRecommendationsKeyRoot,
  tripBuilderCandidatesKey,
  tripKey,
  tripStopReorderMutationKey,
} from "./trip-keys";

export function useCreateTrip() {
  const queryClient = useQueryClient();
  return useMutation<TripMutationResponse, Error, CreateTripWireInput>({
    mutationFn: (input) => requestJson<TripMutationResponse>("/api/trips", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    onSuccess: async () => {
      await invalidateTripCaches(queryClient);
      toast.success("Flexible Trip plan created.");
    },
    onError: (error) => toast.error(error.message),
  });
}

export function useBuildDriverDayTrip() {
  const queryClient = useQueryClient();
  return useMutation<TripMutationResponse, Error, TripBuilderCreateInput>({
    mutationFn: (input) => requestJson<TripMutationResponse>("/api/trips/builder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    onSuccess: async () => {
      await invalidateTripCaches(queryClient);
      toast.success("Driver-day Trip built.");
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: tripBuilderCandidatesKey });
      toast.error(error.message);
    },
  });
}

function useTripPostMutation<TInput>(
  tripId: string,
  path: string,
  successMessage: string
) {
  const queryClient = useQueryClient();
  return useMutation<TripMutationResponse, Error, TInput>({
    scope: { id: `trip-${tripId}-writes` },
    mutationFn: (input) => requestJson<TripMutationResponse>(
      `/api/trips/${encodeURIComponent(tripId)}/${path}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }
    ),
    onSuccess: async () => {
      await invalidateTripCaches(queryClient);
      toast.success(successMessage);
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: tripKey(tripId) });
      toast.error(error.message);
    },
  });
}

export function useMarkTripReady(tripId: string) {
  return useTripPostMutation<TripReadyInput>(tripId, "ready", "Trip marked ready.");
}

export function useReleaseTrip(tripId: string) {
  return useTripPostMutation<TripReleaseInput>(tripId, "release", "Trip released to the driver.");
}

export function useAmendTrip(tripId: string) {
  return useTripPostMutation<TripAmendInput>(tripId, "amend", "Trip plan amendment saved.");
}

export function useExecuteTrip(tripId: string) {
  return useTripPostMutation<TripExecutionInput>(tripId, "execute", "Trip progress updated.");
}

export function useCompleteTrip(tripId: string) {
  return useTripPostMutation<TripCompleteInput>(tripId, "complete", "Trip closed and ready for payroll.");
}

export function useCancelTrip(tripId: string) {
  return useTripPostMutation<TripCancelInput>(tripId, "cancel", "Trip cancelled; loads returned to Direct dispatch.");
}

export function useAssignTripResources(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation<TripMutationResponse, Error, TripAssignment>({
    scope: { id: `trip-${tripId}-writes` },
    mutationFn: (input) => requestJson<TripMutationResponse>(
      `/api/trips/${encodeURIComponent(tripId)}/assignment`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }
    ),
    onSuccess: async () => {
      await invalidateTripCaches(queryClient);
      toast.success("Trip assignment saved.");
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: tripKey(tripId) });
      void queryClient.invalidateQueries({
        queryKey: [...tripAssignmentRecommendationsKeyRoot, tripId],
      });
      toast.error(error.message);
    },
  });
}

export function useUpdateTripPlan(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation<TripMutationResponse, Error, TripPlanUpdateInput>({
    scope: { id: `trip-${tripId}-writes` },
    mutationFn: (input) => requestJson<TripMutationResponse>(
      `/api/trips/${encodeURIComponent(tripId)}/plan`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }
    ),
    onSuccess: async () => {
      await invalidateTripCaches(queryClient);
      toast.success("Trip plan details saved.");
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: tripKey(tripId) });
      toast.error(error.message);
    },
  });
}

export function useAddTripLoad(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation<TripMutationResponse, Error, TripLoadMutation>({
    mutationKey: ["trip-write", tripId, "add-load"],
    scope: { id: `trip-${tripId}-writes` },
    mutationFn: (input) => requestJson<TripMutationResponse>(
      `/api/trips/${encodeURIComponent(tripId)}/loads`,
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
      void queryClient.invalidateQueries({ queryKey: tripKey(tripId) });
      toast.error(error.message);
    },
  });
}

/**
 * Remove an active load from a Planning Trip.
 *
 * The server is the real gate (`removeLoadFromTrip` → `readPlanningTrip` rejects
 * any non-Planning Trip, and the route requires admin/dispatcher); the drawer
 * only mirrors that rule so a dispatcher is not offered a button that always
 * 409s. C-4: success routes through `invalidateTripCaches`, because removal also
 * changes the unplanned-freight rail, the load list, and the route/economics.
 */
export function useRemoveTripLoad(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation<TripMutationResponse, Error, TripLoadMutation>({
    mutationKey: ["trip-write", tripId, "remove-load"],
    scope: { id: `trip-${tripId}-writes` },
    mutationFn: (input) => requestJson<TripMutationResponse>(
      `/api/trips/${encodeURIComponent(tripId)}/loads`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }
    ),
    onSuccess: async () => {
      await invalidateTripCaches(queryClient);
      toast.success("Load removed. Its stops are cancelled and the load is Unplanned again.");
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: tripKey(tripId) });
      toast.error(error.message);
    },
  });
}

export function useReorderTripStops(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation<TripMutationResponse, Error, TripStopReorder, { before: TripDetail | undefined }>({
    mutationKey: tripStopReorderMutationKey(tripId),
    scope: { id: `trip-${tripId}-writes` },
    mutationFn: (input) => requestJson<TripMutationResponse>(
      `/api/trips/${encodeURIComponent(tripId)}/reorder`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }
    ),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: tripKey(tripId) });
      const before = queryClient.getQueryData<TripDetail>(tripKey(tripId));
      if (before) {
        const order = new Map(input.stopIds.map((id, index) => [id, index + 1]));
        const stops = [...before.stops]
          .sort((left, right) => (order.get(left.id) ?? left.sequence) - (order.get(right.id) ?? right.sequence))
          .map((stop, index) => ({ ...stop, sequence: index + 1 }));
        const capacity = analyzeTripCapacity(
          stops,
          before.movements,
          before.capacity.nominalCapacity
        );
        queryClient.setQueryData<TripDetail>(tripKey(tripId), {
          ...before,
          version: before.version + 1,
          stops,
          capacity,
          readiness: { ...before.readiness, capacity },
        });
      }
      return { before };
    },
    onError: (error, _input, context) => {
      if (context?.before) queryClient.setQueryData(tripKey(tripId), context.before);
      void queryClient.invalidateQueries({ queryKey: tripKey(tripId) });
      toast.error(error.message);
    },
    onSuccess: async () => {
      await invalidateTripCaches(queryClient);
      toast.success("Stop order saved.");
    },
  });
}
