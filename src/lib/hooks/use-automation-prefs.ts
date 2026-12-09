"use client";

/**
 * Client-only transport for org automation controls. Keep this module free of
 * server imports: the shared vocabulary is deliberately DB-free, while all
 * persistence stays behind /api/settings/automations (C-8).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AutomationKey, AutomationPrefs } from "@/lib/automation-prefs-shared";
import { requestJson } from "./request-json";

export const automationPrefsKey = ["automation-prefs"] as const;

export function useAutomationPrefs() {
  return useQuery<AutomationPrefs>({
    queryKey: automationPrefsKey,
    queryFn: () => requestJson<AutomationPrefs>("/api/settings/automations"),
    staleTime: 60_000,
  });
}

interface AutomationUpdate {
  key: AutomationKey;
  enabled: boolean;
}

interface AutomationUpdateContext {
  previous?: AutomationPrefs;
}

export function useUpdateAutomationPref() {
  const queryClient = useQueryClient();
  return useMutation<AutomationPrefs, Error, AutomationUpdate, AutomationUpdateContext>({
    scope: { id: "automation-prefs" },
    mutationFn: (body) =>
      requestJson<AutomationPrefs>("/api/settings/automations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    onMutate: async ({ key, enabled }) => {
      await queryClient.cancelQueries({ queryKey: automationPrefsKey });
      const previous = queryClient.getQueryData<AutomationPrefs>(automationPrefsKey);
      if (previous) {
        queryClient.setQueryData<AutomationPrefs>(automationPrefsKey, {
          ...previous,
          [key]: enabled,
        });
      }
      return { previous };
    },
    onError: (_error, _input, context) => {
      if (context?.previous) {
        queryClient.setQueryData(automationPrefsKey, context.previous);
      }
    },
    onSuccess: (prefs) => {
      queryClient.setQueryData(automationPrefsKey, prefs);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: automationPrefsKey }),
  });
}
