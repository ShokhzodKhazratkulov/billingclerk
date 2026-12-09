"use client";

/**
 * Trip driver-pay POLICY data layer — the client consumer of
 * /api/trips/compensation-policies (GET list, POST new effective-dated
 * revision, DELETE end the active policy).
 *
 * The server owns every stored rate; nothing here computes, defaults, or
 * repairs one. Both writes fan out `invalidateTripCaches`, because a revision
 * changes what every completed Trip's compensation preview calculates (C-4).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import {
  parseTripCompensationPolicyListResponse,
  type TripCompensationPolicyRevisionInput,
  type TripCompensationPolicyView,
} from "@/lib/trips/compensation-contract";
import { RequestJsonError, requestJson } from "./request-json";
import { invalidateTripCaches, tripCompensationPoliciesKey } from "./trip-keys";

const POLICIES_PATH = "/api/trips/compensation-policies";

/** End the CURRENT open revision for one driver (DELETE body). */
export interface EndTripCompensationPolicyInput {
  driverId: string;
  effectiveTo?: string;
}

/**
 * A 200 whose rates arrived unreadable is deploy skew, not a $0 policy —
 * `formatUSD(null)` would paint "$0.00" over a rate nobody set. Validate on
 * arrival and fail the query with a named code instead (defect class C-5).
 */
export function readTripCompensationPolicies(raw: unknown): TripCompensationPolicyView[] {
  const parsed = parseTripCompensationPolicyListResponse(raw);
  if (!parsed.ok) {
    throw new RequestJsonError(
      `The server's pay-policy response did not match the expected contract (${parsed.issue}).`,
      200,
      "response_invalid"
    );
  }
  return parsed.value;
}

/**
 * Every non-2xx here is a STATE the settings surface must name (403 role or
 * feature switch, 404 driver, 409 window), so a retry would only hide the
 * server's sentence behind a spinner.
 */
export function useTripCompensationPolicies(enabled: boolean) {
  return useQuery<TripCompensationPolicyView[]>({
    queryKey: tripCompensationPoliciesKey,
    queryFn: async () => readTripCompensationPolicies(await requestJson<unknown>(POLICIES_PATH)),
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useReviseTripCompensationPolicy() {
  const queryClient = useQueryClient();
  return useMutation<
    TripCompensationPolicyView,
    Error,
    TripCompensationPolicyRevisionInput
  >({
    mutationFn: (input) =>
      requestJson<TripCompensationPolicyView>(POLICIES_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }),
    onSuccess: async () => {
      await invalidateTripCaches(queryClient);
      toast.success("Trip pay policy revision saved.");
    },
    onError: (error) => toast.error(error.message),
  });
}

export function useEndTripCompensationPolicy() {
  const queryClient = useQueryClient();
  return useMutation<
    TripCompensationPolicyView,
    Error,
    EndTripCompensationPolicyInput
  >({
    mutationFn: (input) =>
      requestJson<TripCompensationPolicyView>(POLICIES_PATH, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }),
    onSuccess: async () => {
      await invalidateTripCaches(queryClient);
      toast.success("Trip pay policy ended.");
    },
    onError: (error) => toast.error(error.message),
  });
}
