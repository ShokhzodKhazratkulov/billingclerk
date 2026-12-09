"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InvoiceDelivery } from "@/lib/invoice-delivery-shared";
import type { InvoiceEmailPreviewResponse } from "@/lib/invoice-email-shared";
import { requestJson } from "@/lib/hooks/request-json";
import { invoiceEmailPreviewKey } from "@/lib/hooks/invoice-document-keys";

export const invoiceDeliveriesKey = ["invoice-deliveries"] as const;

export function useInvoiceDeliveries() {
  return useQuery<InvoiceDelivery[]>({
    queryKey: invoiceDeliveriesKey,
    queryFn: () => requestJson("/api/invoices/resend"),
  });
}

/**
 * The exact email a reminder send would dispatch — fetched when the review
 * dialog opens (enabled gate), never cached across opens (a stale preview
 * defeats the point of reviewing), never retried (a 422 blocked-state is an
 * answer, not a transient failure).
 */
export function useInvoiceEmailPreview(loadId: string | null) {
  return useQuery<InvoiceEmailPreviewResponse, Error>({
    queryKey: invoiceEmailPreviewKey(loadId),
    enabled: loadId !== null,
    queryFn: () => requestJson(`/api/invoices/email-preview?loadId=${encodeURIComponent(loadId ?? "")}`),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

export function useResendInvoice() {
  const queryClient = useQueryClient();
  return useMutation<{ sent: boolean; duplicate?: boolean }, Error, string>({
    mutationFn: (loadId) => requestJson("/api/invoices/resend", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ loadId, requestId: crypto.randomUUID() }),
    }),
    onSuccess: (_result, loadId) => {
      queryClient.invalidateQueries({ queryKey: invoiceDeliveriesKey });
      queryClient.invalidateQueries({ queryKey: ["audit", "load", loadId] });
    },
  });
}
