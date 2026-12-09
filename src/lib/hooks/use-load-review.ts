"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { loadDocumentsKey, loadsKey } from "@/lib/hooks/use-loads";
import { requestJson } from "./request-json";

export function useConfirmLoadReview() {
  const queryClient = useQueryClient();
  return useMutation<{ ok: true; cleared: boolean }, Error, string>({
    mutationFn: (loadId) =>
      requestJson(`/api/loads/${encodeURIComponent(loadId)}/review`, { method: "POST" }),
    onSuccess: (_data, loadId) => {
      queryClient.invalidateQueries({ queryKey: loadsKey });
      queryClient.invalidateQueries({ queryKey: loadDocumentsKey(loadId) });
      queryClient.invalidateQueries({ queryKey: ["audit", "load", loadId] });
    },
  });
}
