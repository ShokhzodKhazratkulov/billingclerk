"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import { invalidateSettlementCaches } from "./settlement-keys";
import type { CodSettlementPolicy } from "@/lib/settlement-policy";
import type { Statement } from "@/components/settlement-preview";

export interface SettlementProposalUpdate {
  settlementId: string;
  lineId: string;
  expectedVersion: number;
  action: "adjust" | "remove";
  amountCents?: number;
  codPolicy?: CodSettlementPolicy;
  reason: string;
}

export interface SettlementRecurringWaiveUpdate {
  settlementId: string;
  lineId: string;
  expectedVersion: number;
  waived: boolean;
  reason: string;
}

export function useUpdateSettlementProposal() {
  const queryClient = useQueryClient();
  return useMutation<Statement, Error, SettlementProposalUpdate>({
    mutationFn: (input) =>
      requestJson<Statement>("/api/settlements/lines", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }),
    onSuccess: async () => {
      await invalidateSettlementCaches(queryClient);
    },
  });
}

export function useUpdateSettlementRecurringWaive() {
  const queryClient = useQueryClient();
  return useMutation<Statement, Error, SettlementRecurringWaiveUpdate>({
    mutationFn: (input) =>
      requestJson<Statement>("/api/settlements/recurring-lines", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }),
    onSuccess: async () => {
      await invalidateSettlementCaches(queryClient);
    },
  });
}
