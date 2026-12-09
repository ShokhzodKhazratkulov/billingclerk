"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import type { StatementDeliveryChannel, WeeklyStatementDelivery } from "@/lib/statement-delivery";

export const weeklyStatementsKey = (from: string, to: string) => ["weekly-statements", from, to] as const;

export function useWeeklyStatements(from: string, to: string, enabled: boolean) {
  return useQuery<{ statements: WeeklyStatementDelivery[] }>({
    queryKey: weeklyStatementsKey(from, to),
    queryFn: () => requestJson(`/api/settlements/statement/weekly?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    enabled,
  });
}

export function useSendWeeklyStatement(from: string, to: string) {
  const queryClient = useQueryClient();
  return useMutation<
    { sent: boolean; duplicate?: boolean; channel?: StatementDeliveryChannel },
    Error,
    { id: string; channel: StatementDeliveryChannel }
  >({
    mutationFn: (input) => requestJson("/api/settlements/statement", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...input, requestId: crypto.randomUUID() }),
    }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: weeklyStatementsKey(from, to) }),
  });
}
