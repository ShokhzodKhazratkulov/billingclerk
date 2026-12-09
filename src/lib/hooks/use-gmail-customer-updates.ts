"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  GmailCustomerUpdateInterval,
  GmailCustomerUpdatePolicyDto,
  GmailCustomerUpdateWorkspaceDto,
} from "@/lib/gmail/customer-update-types";
import { requestJson } from "@/lib/hooks/request-json";

export const gmailCustomerUpdatesKey = (loadId: string) =>
  ["gmail-customer-updates", loadId] as const;

export interface GmailCustomerUpdatePolicyInput {
  gmailConnectionId: string;
  enabled: boolean;
  toAddresses: string[];
  ccAddresses: string[];
  intervalMinutes: GmailCustomerUpdateInterval;
  inTransitOnly: boolean;
  suppressWhenDelayed: boolean;
  includeLatestGps: boolean;
  attachRateConfirmations: boolean;
  settingsVersion?: number;
}

export interface GmailCustomerUpdateResolutionInput {
  deliveryId: string;
  action: "acknowledge-sent" | "retry-anyway";
}

function workspaceHref(loadId: string): string {
  return `/api/loads/${encodeURIComponent(loadId)}/customer-updates`;
}

export function useGmailCustomerUpdates(
  loadId: string,
  enabled = true
) {
  return useQuery<GmailCustomerUpdateWorkspaceDto>({
    queryKey: gmailCustomerUpdatesKey(loadId),
    queryFn: () =>
      requestJson<GmailCustomerUpdateWorkspaceDto>(workspaceHref(loadId)),
    enabled: Boolean(loadId && enabled),
    staleTime: 30_000,
    retry: false,
  });
}

export function useSaveGmailCustomerUpdates(loadId: string) {
  const queryClient = useQueryClient();
  return useMutation<
    { policy: GmailCustomerUpdatePolicyDto },
    Error,
    GmailCustomerUpdatePolicyInput
  >({
    mutationFn: (input) =>
      requestJson<{ policy: GmailCustomerUpdatePolicyDto }>(
        workspaceHref(loadId),
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        }
      ),
    onSuccess: (result) => {
      queryClient.setQueryData<GmailCustomerUpdateWorkspaceDto>(
        gmailCustomerUpdatesKey(loadId),
        (current) => ({
          policy: result.policy,
          deliveries: current?.deliveries ?? [],
        })
      );
      queryClient.invalidateQueries({
        queryKey: gmailCustomerUpdatesKey(loadId),
      });
    },
  });
}

export function useResolveGmailCustomerUpdate(loadId: string) {
  const queryClient = useQueryClient();
  return useMutation<
    GmailCustomerUpdateWorkspaceDto,
    Error,
    GmailCustomerUpdateResolutionInput
  >({
    mutationFn: (input) =>
      requestJson<GmailCustomerUpdateWorkspaceDto>(
        `${workspaceHref(loadId)}/resolve`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        }
      ),
    onSuccess: (workspace) => {
      queryClient.setQueryData(
        gmailCustomerUpdatesKey(loadId),
        workspace
      );
    },
  });
}
