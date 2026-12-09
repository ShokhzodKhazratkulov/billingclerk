"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { requestJson } from "@/lib/hooks/request-json";
// One shared contract instead of a hand-copied twin. A field the server adds
// but the client type omits is a fact silently withheld from the screen, which
// is the exact class of defect the redirect destination was lost to.
import type { McpGrantSummary } from "@/lib/mcp/connection-display";

export type { McpGrantSummary };

export const mcpGrantsKey = ["mcp-grants"] as const;

export function useMcpGrants() {
  return useQuery({
    queryKey: mcpGrantsKey,
    queryFn: () => requestJson<{ grants: McpGrantSummary[] }>("/api/mcp/grants"),
  });
}

export function useRevokeMcpGrant() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (grantId: string) =>
      requestJson<{ ok: true }>(`/api/mcp/grants/${encodeURIComponent(grantId)}`, {
        method: "DELETE",
      }),
    // A lost response is ambiguous: the server may already have committed the
    // revoke. Always reconcile instead of leaving a stale, retryable row.
    onSettled: () => queryClient.invalidateQueries({ queryKey: mcpGrantsKey }),
  });
}
