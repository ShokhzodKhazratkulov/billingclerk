"use client";

import { useMutation, useQueryClient, type UseMutationOptions } from "@tanstack/react-query";
import { requestJson } from "@/lib/hooks/request-json";
import { loadsKey } from "@/lib/hooks/use-loads";

type GenerateInvoiceResult = { success: boolean; created?: boolean; invoiceNumber?: string; message?: string };

/**
 * useGenerateInvoice — POST /api/invoices { loadId }. Allocates a real
 * INV-YYYYMM-NNNN number, sets the terms-based due date, flips invoiceStatus to
 * "Invoiced", and (if connected) pushes to QBO — all via the shared createInvoice
 * the bot already uses. Idempotent: a second call returns the same number. On
 * success invalidates ['loads'] so the row reflects the new number/status/due.
 * (Extracted from use-loads.ts — same contract, LOC-ratchet split.)
 */
export function useGenerateInvoice(
  options?: Omit<UseMutationOptions<GenerateInvoiceResult, Error, string>, "mutationFn">
) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<GenerateInvoiceResult, Error, string>({
    mutationFn: (loadId) =>
      requestJson<GenerateInvoiceResult>("/api/invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ loadId }),
      }),
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: loadsKey });
      qc.invalidateQueries({ queryKey: ["audit", "load", args[1]] });
      onSuccess?.(...args);
    },
    ...rest,
  });
}
