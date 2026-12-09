"use client";

/**
 * Trip driver-pay data layer: one read of the server's compensation state plus
 * the two writes it allows. The server owns every amount — nothing here
 * computes, defaults, or caches money of its own.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import {
  parseTripCompensationPreviewResponse,
  type TripCompensationConfirmInput,
  type TripCompensationPreview,
  type TripCompensationVoidInput,
} from "@/lib/trips/compensation-contract";
import type { TripMutationResponse } from "@/lib/trips/types";
import { RequestJsonError, requestJson } from "./request-json";
import { invalidateTripCaches, tripCompensationKey, tripKey } from "./trip-keys";
import type { TripDriverPayFailure } from "@/lib/trips/compensation-view";

/** Narrow an unknown query/mutation error into the panel's failure contract. */
export function tripDriverPayFailure(error: unknown): TripDriverPayFailure | null {
  if (error instanceof RequestJsonError) {
    return { status: error.status, code: error.code, message: error.message };
  }
  if (error instanceof Error) return { status: 0, code: null, message: error.message };
  return null;
}

/**
 * A 200 is not automatically readable: `formatUSD(null)` renders "$0.00", so a
 * body missing `calculation.driverPayCents` (deploy skew) would paint an amount
 * the server never sent. Validate on arrival and turn a mismatch into a named
 * state instead (defect class C-5).
 */
export function readTripCompensationResponse(raw: unknown): TripCompensationPreview {
  const parsed = parseTripCompensationPreviewResponse(raw);
  if (!parsed.ok) {
    throw new RequestJsonError(
      `The server's driver-pay response did not match the expected contract (${parsed.issue}).`,
      200,
      "response_invalid"
    );
  }
  return parsed.value;
}

/**
 * Every non-2xx from this endpoint is a STATE the Financial tab must name — 409
 * trip_not_completed, 422 policy/mileage/manual gaps, 403 feature or role — so
 * retrying would only hide it behind a spinner. `refetchOnWindowFocus` is off
 * for the same reason: an errored, never-retried query would otherwise re-issue
 * the identical refused GET every time the tab regains focus.
 */
export function useTripCompensation(tripId: string | null, enabled: boolean) {
  return useQuery<TripCompensationPreview>({
    queryKey: tripCompensationKey(tripId ?? ""),
    queryFn: async () =>
      readTripCompensationResponse(
        await requestJson<unknown>(`/api/trips/${encodeURIComponent(tripId ?? "")}/compensation`)
      ),
    enabled: Boolean(tripId) && enabled,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

/**
 * The preview POST is a pure calculation the server performs for an
 * operator-entered manual amount (roles admin | dispatcher | accountant). It
 * writes nothing, so it deliberately does NOT invalidate any cache.
 *
 * `manualDriverPayCents` is nullable in `tripCompensationPreviewSchema`: the
 * closeout step asks for a policy-driven calculation with no manual amount at
 * all, which is a null, never an omitted-and-defaulted 0 (C-5).
 */
export function useTripCompensationPreview(tripId: string) {
  return useMutation<TripCompensationPreview, Error, { manualDriverPayCents: number | null }>({
    mutationFn: async (input) =>
      readTripCompensationResponse(
        await requestJson<unknown>(
          `/api/trips/${encodeURIComponent(tripId)}/compensation/preview`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
          }
        )
      ),
    onError: (error) => toast.error(error.message),
  });
}

export function useConfirmTripCompensation(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation<TripMutationResponse, Error, TripCompensationConfirmInput>({
    scope: { id: `trip-${tripId}-writes` },
    mutationFn: (input) =>
      requestJson<TripMutationResponse>(
        `/api/trips/${encodeURIComponent(tripId)}/compensation`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        }
      ),
    onSuccess: async () => {
      await invalidateTripCaches(queryClient);
      toast.success("Trip driver pay confirmed.");
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: tripKey(tripId) });
      toast.error(error.message);
    },
  });
}

export function useVoidTripCompensation(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation<TripMutationResponse, Error, TripCompensationVoidInput>({
    scope: { id: `trip-${tripId}-writes` },
    mutationFn: (input) =>
      requestJson<TripMutationResponse>(
        `/api/trips/${encodeURIComponent(tripId)}/compensation`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        }
      ),
    onSuccess: async () => {
      await invalidateTripCaches(queryClient);
      toast.success("Trip driver pay voided.");
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: tripKey(tripId) });
      toast.error(error.message);
    },
  });
}
