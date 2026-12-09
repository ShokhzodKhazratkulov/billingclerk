"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import {
  invalidateSettlementCaches,
  settlementPolicyKey,
} from "./settlement-keys";
import type { SettlementEligibilityBasis } from "@/lib/settlement-eligibility-basis";
import type { CodSettlementPolicy } from "@/lib/settlement-policy";

export interface SettlementPolicySettings {
  orgPolicy: CodSettlementPolicy;
  eligibilityBasis: SettlementEligibilityBasis;
  drivers: Array<{
    id: string;
    name: string;
    codSettlementPolicy: CodSettlementPolicy | null;
  }>;
}

export type SettlementPolicyUpdate =
  | { orgPolicy: CodSettlementPolicy }
  | { eligibilityBasis: SettlementEligibilityBasis }
  | { driverId: string; driverPolicy: CodSettlementPolicy | null };

export function useSettlementPolicySettings() {
  return useQuery<SettlementPolicySettings>({
    queryKey: settlementPolicyKey,
    queryFn: () => requestJson<SettlementPolicySettings>("/api/settings/settlement-policy"),
  });
}

export function useUpdateSettlementPolicy() {
  const queryClient = useQueryClient();
  return useMutation<SettlementPolicySettings, Error, SettlementPolicyUpdate>({
    mutationFn: (input) =>
      requestJson<SettlementPolicySettings>("/api/settings/settlement-policy", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }),
    onSuccess: async (data) => {
      queryClient.setQueryData(settlementPolicyKey, data);
      queryClient.invalidateQueries({ queryKey: ["drivers"] });
      await invalidateSettlementCaches(queryClient);
    },
  });
}
