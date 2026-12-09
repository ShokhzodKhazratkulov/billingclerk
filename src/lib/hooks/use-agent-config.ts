"use client";

/**
 * THE AR AGENT'S CONFIG HOOKS — moved here unchanged from
 * `use-agent-actions.ts` when the legacy Agent Inbox hooks were deleted (R11).
 *
 * These read and write `GET|PUT /api/agent-config`, which is NOT part of the
 * legacy queue: it is the AR agent's kill switch, autonomy tier and send caps —
 * the settings screen's own surface, backed by `src/lib/ar-agent/config.ts`, and
 * completely unaffected by the flip. They only lived in the deleted module
 * because everything AR-adjacent did.
 *
 * ZERO SERVER IMPORTS BY LAW (C-8): `"use client"` consumers only.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { requestJson } from "@/lib/hooks/request-json";

export const agentConfigKey = ["agent-config"] as const;

/** GET /api/agent-config response (src/lib/ar-agent/config.ts's ArAgentConfig). */
export interface AgentConfig {
  enabled: boolean;
  /**
   * ONE MEMBER, matching `SERVER_ACCEPTED_AUTONOMY` (src/lib/ar-agent/config.ts).
   *
   * Not the stored vocabulary: `normalizeConfig` coerces every legacy value to
   * `"draft-only"` on READ, and the write schema 400s anything else, so no
   * other value can cross this boundary in either direction. Typing the client
   * union wider than the server's accepted set is how a picker ends up
   * offering a tier every save rejects (the C-17 drift this narrowing closes);
   * `ar-agent-section.autonomy.test.ts` asserts the two lists agree.
   */
  autonomy: "draft-only";
  maxAutoSendsPerDay: number;
  maxPerBrokerPerDay: number;
}

export function useAgentConfig(enabled = true) {
  return useQuery<AgentConfig>({
    queryKey: agentConfigKey,
    queryFn: () => requestJson<AgentConfig>("/api/agent-config"),
    staleTime: 30_000,
    enabled,
  });
}

/** PUT /api/agent-config — a partial patch merges over the current config
 *  server-side. Re-reads after writing (never an optimistic echo), so
 *  onSuccess seeds the cache with the authoritative normalized config. */
export function useUpdateAgentConfig() {
  const qc = useQueryClient();
  return useMutation<AgentConfig, Error, Partial<AgentConfig>>({
    mutationFn: (patch) =>
      requestJson<AgentConfig>("/api/agent-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      }),
    onSuccess: (data) => {
      qc.setQueryData(agentConfigKey, data);
      qc.invalidateQueries({ queryKey: agentConfigKey });
    },
  });
}
