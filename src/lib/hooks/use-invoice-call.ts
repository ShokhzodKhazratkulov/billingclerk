"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { arFollowUpsKey } from "@/lib/hooks/ar-query-keys";
import { requestJson } from "@/lib/hooks/request-json";

export type InvoiceCallOutcome = "promise-to-pay" | "dispute" | "no-answer";

export interface InvoiceCallInput {
  loadId: string;
  note: string;
  outcome?: InvoiceCallOutcome;
  promisedDate?: string;
}

export function useLogInvoiceCall() {
  const queryClient = useQueryClient();
  return useMutation<
    { ok: true; followUpKind: "promise" | "dispute-hold" | null; pausedUntil: string | null },
    Error,
    InvoiceCallInput
  >({
    mutationFn: (input) => requestJson("/api/invoices/call", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    onSuccess: (_result, input) => {
      queryClient.invalidateQueries({ queryKey: arFollowUpsKey });
      queryClient.invalidateQueries({ queryKey: ["audit", "load", input.loadId] });
    },
  });
}
