"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { loadsKey, type OrderVehicle } from "@/lib/hooks/use-loads";
import { inspectionKeyRoot } from "@/lib/hooks/use-inspections";
import { RequestJsonError, requestJson } from "@/lib/hooks/request-json";
import type { VehicleDetailInput } from "@/lib/p6/vehicle-contract";
import { invalidateTripCaches } from "@/lib/hooks/trip-keys";

export interface ReplaceOrderVehiclesInput {
  orderId: string;
  loadId: string;
  expectedOrderUpdatedAt: string;
  vehicles: VehicleDetailInput[];
  reason?: string | null;
}

export function useReplaceOrderVehicles() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ orderId, ...body }: ReplaceOrderVehiclesInput) =>
      requestJson<{ ok: true; vehicles: OrderVehicle[]; orderUpdatedAt: string }>(
        `/api/orders/${encodeURIComponent(orderId)}/vehicles`,
        { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
      ),
    onSuccess: async (_data, input) => {
      queryClient.invalidateQueries({ queryKey: ["audit", "load", input.loadId] });
      queryClient.invalidateQueries({ queryKey: ["audit", "order", input.orderId] });
      queryClient.invalidateQueries({ queryKey: inspectionKeyRoot });
      await invalidateTripCaches(queryClient);
    },
    onError: (error) => {
      // A stale optimistic version needs a canonical refresh, but the editor's
      // dirty local rows remain intact so the operator can retry without typing
      // the second/third vehicle again.
      if (error instanceof RequestJsonError && error.code === "STALE") {
        queryClient.invalidateQueries({ queryKey: loadsKey });
      }
    },
  });
}

export interface SplitOrderInput {
  orderId: string;
  sourceLoadId: string;
  selectedVehicleIds: string[];
  newDriverId: string;
  expectedOrderUpdatedAt: string;
  sourceAllocation: { allocatedGrossCents: number; driverPayCents: number };
  newAllocation: { allocatedGrossCents: number; driverPayCents: number };
}

export function useSplitOrder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ orderId, ...body }: SplitOrderInput) =>
      requestJson<{ ok: true; sourceLoadId: string; newLoadId: string; splitSequence: number }>(
        `/api/orders/${encodeURIComponent(orderId)}/split`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
      ),
    onSuccess: async (_data, input) => {
      queryClient.invalidateQueries({ queryKey: ["audit", "load", input.sourceLoadId] });
      queryClient.invalidateQueries({ queryKey: ["audit", "order", input.orderId] });
      queryClient.invalidateQueries({ queryKey: ["settlements"] });
      queryClient.invalidateQueries({ queryKey: inspectionKeyRoot });
      // Split conservation rewrites both LoadCompensation rows without a Trip
      // version bump. Force a new Trip-detail fingerprint, but never refetch a
      // paid route/opportunity under the obsolete key.
      await invalidateTripCaches(queryClient);
    },
  });
}
