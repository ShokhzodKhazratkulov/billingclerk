"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import { loadsKey, type Load } from "./use-loads";
import { requestJson } from "./request-json";
import type { BoardMovePlan } from "@/lib/load-board-order";

interface Snapshot {
  id: string;
  boardPosition: number | null;
  driverId: string | null;
  pickupDate: string | null;
}

export function useBoardOrder() {
  const queryClient = useQueryClient();
  return useMutation<Load, Error, BoardMovePlan, { before: Snapshot[] }>({
    scope: { id: "dispatch-board-order" },
    mutationFn: (plan) =>
      requestJson<Load>("/api/loads", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(plan),
      }),
    onMutate: async (plan) => {
      await queryClient.cancelQueries({ queryKey: loadsKey });
      const current = queryClient.getQueryData<Load[]>(loadsKey) ?? [];
      const affected = new Set([plan.id, ...plan.boardPositions.map(({ id }) => id)]);
      const before = current
        .filter((load) => affected.has(load.id))
        .map((load) => ({
          id: load.id,
          boardPosition: load.boardPosition,
          driverId: load.driverId,
          pickupDate: load.pickupDate,
        }));
      const positions = new Map(plan.boardPositions.map((item) => [item.id, item.position]));
      queryClient.setQueryData<Load[]>(loadsKey, current.map((load) => {
        if (!affected.has(load.id)) return load;
        return {
          ...load,
          ...(positions.has(load.id) ? { boardPosition: positions.get(load.id) ?? null } : {}),
          ...(load.id === plan.id && plan.driverId !== undefined
            ? { driverId: plan.driverId === "" ? null : plan.driverId }
            : {}),
          ...(load.id === plan.id && plan.pickupDate !== undefined
            ? { pickupDate: plan.pickupDate }
            : {}),
        };
      }));
      return { before };
    },
    onError: (error, _plan, context) => {
      const before = new Map(context?.before.map((item) => [item.id, item]) ?? []);
      queryClient.setQueryData<Load[]>(loadsKey, (current) => current?.map((load) => {
        const snapshot = before.get(load.id);
        return snapshot ? { ...load, ...snapshot } : load;
      }));
      queryClient.invalidateQueries({ queryKey: loadsKey });
      toast.error(error.message);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: loadsKey });
      toast.success("Load order saved.");
    },
  });
}
