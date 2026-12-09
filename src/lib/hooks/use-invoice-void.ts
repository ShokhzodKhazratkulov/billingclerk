"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { loadsKey, type Load } from "@/lib/hooks/use-loads";
import { requestJson } from "@/lib/hooks/request-json";
import { invoiceDeliveriesKey } from "@/lib/hooks/use-invoice-resend";
import { invalidatePaymentViews, paymentsKeyRoot } from "@/lib/hooks/use-payments";

export interface InvoiceVoidInput {
  loadId: string;
  reason: string;
  expectedInvoiceNumber: string | null;
}

interface InvoiceVoidSnapshot {
  financials: Load["financials"];
}

export function useInvoiceVoid() {
  const queryClient = useQueryClient();
  return useMutation<
    { ok: true; loadId: string; priorStatus: string; priorInvoiceNumber: string | null },
    Error,
    InvoiceVoidInput,
    { before?: InvoiceVoidSnapshot }
  >({
    scope: { id: "invoice-void" },
    mutationFn: (input) => requestJson("/api/invoices/void", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: loadsKey });
      const current = queryClient.getQueryData<Load[]>(loadsKey);
      const load = current?.find(({ id }) => id === input.loadId);
      const before = load ? { financials: load.financials } : undefined;
      queryClient.setQueryData<Load[]>(loadsKey, current?.map((row) =>
        row.id === input.loadId && row.financials
          ? { ...row, financials: { ...row.financials, invoiceStatus: "Pending", invoiceNumber: null, invoiceVoidedAt: new Date().toISOString() } }
          : row));
      return { before };
    },
    onError: (_error, input, context) => {
      if (!context?.before) return;
      const financials = context.before.financials ?? null;
      queryClient.setQueryData<Load[]>(loadsKey, (current) => current?.map((row) =>
        row.id === input.loadId ? { ...row, financials } : row));
    },
    onSettled: async (_result, _error, input) => {
      await Promise.all([
        invalidatePaymentViews(queryClient),
        queryClient.invalidateQueries({ queryKey: paymentsKeyRoot }),
        queryClient.invalidateQueries({ queryKey: invoiceDeliveriesKey }),
        queryClient.invalidateQueries({ queryKey: ["audit", "load", input.loadId] }),
      ]);
    },
  });
}
