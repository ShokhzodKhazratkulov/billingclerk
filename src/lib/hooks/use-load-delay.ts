"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { loadsKey, type Load } from "./use-loads";
import { requestJson } from "./request-json";
import type { LoadDelayInput } from "@/lib/load-delay-shared";

interface DelaySnapshot {
  delayReason: string | null;
  delayedAt: string | null;
}

export function useLoadDelay() {
  const queryClient = useQueryClient();
  return useMutation<{ delayReason: string | null; delayedAt: string | null }, Error, LoadDelayInput, { before?: DelaySnapshot }>({
    scope: { id: "load-delay" },
    mutationFn: (input) => requestJson("/api/tma/delay", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: loadsKey });
      const current = queryClient.getQueryData<Load[]>(loadsKey);
      const load = current?.find(({ id }) => id === input.loadId);
      const before = load ? { delayReason: load.delayReason, delayedAt: load.delayedAt } : undefined;
      queryClient.setQueryData<Load[]>(loadsKey, current?.map((row) => row.id === input.loadId
        ? { ...row, delayReason: input.reason, delayedAt: input.reason ? new Date().toISOString() : null }
        : row));
      return { before };
    },
    onError: (_error, input, context) => {
      if (!context?.before) return;
      queryClient.setQueryData<Load[]>(loadsKey, (current) => current?.map((row) =>
        row.id === input.loadId ? { ...row, ...context.before } : row));
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: loadsKey }),
  });
}
