"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { requestJson } from "./request-json";

export function usePhoneCheckin() {
  const queryClient = useQueryClient();
  return useMutation<{ ok: true }, Error, { loadId: string; note: string | null }>({
    mutationFn: (input) => requestJson<{ ok: true }>("/api/loads/checkins", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    onSuccess: (_data, input) => queryClient.invalidateQueries({ queryKey: ["load-checkins", input.loadId] }),
  });
}
