"use client";

import {
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { requestJson } from "@/lib/hooks/request-json";

export interface OrganizationChoice {
  id: string;
  name: string;
  role: string;
}

interface OrganizationsResponse {
  activeOrgId: string | null;
  organizations: OrganizationChoice[];
}

export const organizationsKey = ["organizations"] as const;

export function useOrganizations() {
  return useQuery<OrganizationsResponse>({
    queryKey: organizationsKey,
    queryFn: () =>
      requestJson<OrganizationsResponse>("/api/organizations"),
    staleTime: 5 * 60_000,
  });
}

export function useSwitchOrganization() {
  const queryClient = useQueryClient();
  return useMutation<{ ok: true; activeOrgId: string }, Error, string>({
    mutationFn: (orgId) =>
      requestJson("/api/organizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orgId }),
      }),
    onSuccess: () => {
      queryClient.clear();
      window.location.reload();
    },
  });
}
