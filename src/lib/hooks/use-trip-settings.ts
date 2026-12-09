"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import type { TripSettings, TripSettingsPatch } from "@/lib/trips/settings-contract";
import { invalidateTripCaches } from "./trip-keys";
import { requestJson } from "./request-json";

export const tripSettingsKey = ["trip-settings"] as const;

export function useTripSettings() {
  return useQuery<TripSettings>({
    queryKey: tripSettingsKey,
    queryFn: () => requestJson<TripSettings>("/api/settings/trips"),
  });
}

export function useUpdateTripSettings() {
  const queryClient = useQueryClient();
  return useMutation<TripSettings, Error, TripSettingsPatch>({
    mutationFn: (patch) => requestJson<TripSettings>("/api/settings/trips", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }),
    onSuccess: async (settings) => {
      queryClient.setQueryData(tripSettingsKey, settings);
      await invalidateTripCaches(queryClient);
      toast.success("Trip Operations settings saved.");
    },
    onError: (error) => toast.error(error.message),
  });
}
