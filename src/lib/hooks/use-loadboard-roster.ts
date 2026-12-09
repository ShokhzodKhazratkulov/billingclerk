"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import type { LoadboardRosterResponse } from "@/lib/loadboard-roster-shared";

export const loadboardRosterKey = ["loadboard-roster"] as const;

export function useLoadboardRoster() {
  return useQuery<LoadboardRosterResponse>({
    queryKey: loadboardRosterKey,
    queryFn: () => requestJson<LoadboardRosterResponse>("/api/loadboard-roster"),
    staleTime: 60_000,
  });
}

export function useUpdateLoadboardRoster() {
  const queryClient = useQueryClient();
  return useMutation<LoadboardRosterResponse, Error, string[]>({
    mutationFn: (driverIds) =>
      requestJson<LoadboardRosterResponse>("/api/loadboard-roster", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ driverIds }),
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(loadboardRosterKey, data);
      queryClient.invalidateQueries({ queryKey: loadboardRosterKey });
    },
  });
}

