"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { loadsKey } from "@/lib/hooks/load-keys";
import { invalidateOperationalAnalytics } from "@/lib/hooks/operational-analytics-keys";
import { customerCreditKeyRoot } from "@/lib/hooks/credit-limit-keys";
import { requestJson } from "@/lib/hooks/request-json";
import { invoiceDeliveriesKey } from "@/lib/hooks/use-invoice-resend";
import {
  customerArKey,
  invalidatePaymentViews,
} from "@/lib/hooks/use-payments";
import type { AccessorialKind } from "@/lib/revenue/accessorial-vocabulary";
import type { AccessorialRow } from "@/lib/revenue/accessorial-view";

export const accessorialsKey = (loadId: string) => ["load-accessorials", loadId] as const;

export type AccessorialMutation =
  | {
      action: "create";
      kind: AccessorialKind;
      amount: string;
      vehicleId?: string | null;
      billable: boolean;
      notes?: string | null;
    }
  | {
      action: "update";
      accessorialId: string;
      kind?: AccessorialKind;
      amount?: string;
      vehicleId?: string | null;
      billable?: boolean;
      notes?: string | null;
    }
  | { action: "approve"; accessorialId: string; approvalReference: string }
  | { action: "revoke-approval"; accessorialId: string }
  | { action: "void"; accessorialId: string };

export async function invalidateAccessorialViews(
  queryClient: QueryClient,
  loadId: string,
  financialsId?: string | null,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: accessorialsKey(loadId) }),
    queryClient.invalidateQueries({ queryKey: loadsKey }),
    queryClient.invalidateQueries({ queryKey: customerArKey }),
    queryClient.invalidateQueries({ queryKey: customerCreditKeyRoot }),
    queryClient.invalidateQueries({ queryKey: invoiceDeliveriesKey }),
    invalidatePaymentViews(queryClient, financialsId ?? undefined),
    invalidateOperationalAnalytics(queryClient),
  ]);
}
export function useLoadAccessorials(loadId: string | null | undefined) {
  return useQuery<AccessorialRow[]>({
    queryKey: accessorialsKey(loadId ?? ""),
    queryFn: async () => {
      const response = await requestJson<{ accessorials: AccessorialRow[] }>(
        `/api/loads/${encodeURIComponent(loadId ?? "")}/accessorials`,
      );
      return response.accessorials;
    },
    enabled: Boolean(loadId),
  });
}

export function useMutateAccessorial(loadId: string, financialsId?: string | null) {
  const queryClient = useQueryClient();
  return useMutation<{ accessorial: AccessorialRow }, Error, AccessorialMutation>({
    mutationFn: (input) => requestJson<{ accessorial: AccessorialRow }>(
      `/api/loads/${encodeURIComponent(loadId)}/accessorials`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    ),
    onSettled: async () => {
      await invalidateAccessorialViews(queryClient, loadId, financialsId);
    },
  });
}
