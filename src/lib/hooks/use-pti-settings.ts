"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PtiSettings, PtiSettingsPatch } from "@/lib/pti-settings-contract";
import { requestJson } from "./request-json";

export const ptiSettingsKey = ["pti-settings"] as const;

export function usePtiSettings() {
  return useQuery<PtiSettings>({
    queryKey: ptiSettingsKey,
    queryFn: () => requestJson<PtiSettings>("/api/settings/pti"),
  });
}

export function useUpdatePtiSettings() {
  const queryClient = useQueryClient();
  return useMutation<PtiSettings, Error, PtiSettingsPatch>({
    mutationFn: (patch) => requestJson<PtiSettings>("/api/settings/pti", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }),
    onSuccess: async (settings) => {
      queryClient.setQueryData(ptiSettingsKey, settings);
      await queryClient.invalidateQueries({ queryKey: ptiSettingsKey });
    },
  });
}
