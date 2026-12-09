"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CreditLimitMode,
  CustomerCreditFacts,
} from "@/lib/credit-limit";
import {
  creditLimitSettingsKey,
  customerCreditKey,
  customerCreditKeyRoot,
} from "@/lib/hooks/credit-limit-keys";
import { requestJson } from "@/lib/hooks/request-json";

export function useCustomerCreditFacts(customerId: string | null | undefined) {
  const id = customerId ?? "";
  return useQuery<CustomerCreditFacts>({
    queryKey: customerCreditKey(id),
    queryFn: () => requestJson<CustomerCreditFacts>(
      `/api/customers/${encodeURIComponent(id)}/credit-limit`,
    ),
    enabled: id.length > 0,
  });
}

export function useCreditLimitPolicy() {
  return useQuery<{ mode: CreditLimitMode }>({
    queryKey: creditLimitSettingsKey,
    queryFn: () => requestJson<{ mode: CreditLimitMode }>(
      "/api/settings/credit-limit",
    ),
  });
}

export function useUpdateCreditLimitPolicy() {
  const queryClient = useQueryClient();
  return useMutation<{ mode: CreditLimitMode }, Error, { mode: CreditLimitMode }>({
    mutationFn: (input) => requestJson<{ mode: CreditLimitMode }>(
      "/api/settings/credit-limit",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    ),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: creditLimitSettingsKey }),
        queryClient.invalidateQueries({ queryKey: customerCreditKeyRoot }),
      ]);
    },
  });
}
