"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { loadsKey } from "./use-loads";
import { requestJson } from "./request-json";
import type { InvoiceBatchResult } from "@/lib/invoice-batch-shared";

export function useGenerateInvoiceBatch() {
  const queryClient = useQueryClient();
  return useMutation<InvoiceBatchResult, Error, string[]>({
    mutationFn: (loadIds) =>
      requestJson<InvoiceBatchResult>("/api/invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ loadIds }),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: loadsKey }),
  });
}
