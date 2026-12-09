"use client";

/**
 * Client data layer for the ACC-1 payment ledger.
 *
 * Every mutation refreshes the invoice history plus every materialized view
 * whose value can change when a receipt/write-off is posted or reversed.
 * Imports are client-safe only (C-8).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { requestJson } from "@/lib/hooks/request-json";
import { loadsKey } from "@/lib/hooks/load-keys";
import { invalidateOperationalAnalytics } from "@/lib/hooks/operational-analytics-keys";
import { inboxKey } from "@/lib/hooks/use-inbox-actions";
import { customerCreditKeyRoot } from "@/lib/hooks/credit-limit-keys";
import { reconEvidenceKey } from "@/lib/hooks/use-recon-agent";
import type {
  PaymentDirection,
  PaymentMethod,
  ShortPayReasonCode,
} from "@/lib/payments/payment-vocabulary";

export const paymentsKeyRoot = ["payments"] as const;
export const paymentHistoryKey = (financialsId: string) =>
  [...paymentsKeyRoot, "invoice", financialsId] as const;
export const remittanceBatchesKeyRoot = [...paymentsKeyRoot, "batches"] as const;
export const remittanceBatchKey = (batchId: string) =>
  [...remittanceBatchesKeyRoot, batchId] as const;
export const customerArKey = ["customers", "ar"] as const;

export interface PaymentHistoryFinancials {
  id: string;
  grossRate: number;
  invoiceAccessorialCents: number;
  paidAmountCents: number | null;
  writeOffCents: number | null;
  invoiceStatus: string;
  invoiceVoidedAt?: string | null;
  paidDate: string | null;
  paymentReference: string | null;
  load: { id: string; loadNumber: string | null; customerName: string };
}

export interface InvoicePaymentRow {
  id: string;
  financialsId: string;
  remittanceBatchId: string | null;
  paymentEvidenceId: string | null;
  claimId: string | null;
  reversesPaymentId: string | null;
  amountCents: number;
  feeCents: number | null;
  direction: string;
  method: string;
  referenceNumber: string | null;
  receivedDate: string;
  shortPayReasonCode: string | null;
  shortPayNotes: string | null;
  actorKind: string;
  postedByEmail: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
}

export interface PaymentHistoryResponse {
  financials: PaymentHistoryFinancials;
  payments: InvoicePaymentRow[];
}

export interface PostPaymentVariables {
  requestId: string;
  financialsId: string;
  amount: string;
  fee?: string | null;
  direction: Exclude<PaymentDirection, "reversal">;
  method: PaymentMethod;
  referenceNumber?: string | null;
  receivedDate: string;
  shortPayReasonCode?: ShortPayReasonCode | null;
  shortPayNotes?: string | null;
  remittanceBatchId?: string | null;
  paymentEvidenceId?: string | null;
  claimId?: string | null;
}

export interface PaymentMutationResult {
  payment?: { id: string; financialsId: string };
  reversal?: { id: string; financialsId: string };
  recompute: {
    after: { paidAmountCents: number | null; writeOffCents: number | null };
    becamePaid: boolean;
    becameUnpaid: boolean;
  };
  deduplicated: boolean;
}

export interface ReversePaymentVariables {
  financialsId: string;
  paymentId: string;
  reason: string;
}

export interface CreateRemittanceBatchVariables {
  requestId: string;
  customerId?: string | null;
  payerLabel: string;
  batchReference?: string | null;
  receivedDate: string;
  statedTotal: string;
  method: PaymentMethod;
  sourceDocumentId?: string | null;
}

export interface RemittanceBatchRow {
  id: string;
  customerId: string | null;
  payerLabel: string;
  batchReference: string | null;
  receivedDate: string;
  statedTotalCents: number;
  method: string;
  status: string;
  customer: { id: string; name: string } | null;
  payments: Array<{
    id: string;
    financialsId: string;
    amountCents: number;
    feeCents: number | null;
    direction: string;
    referenceNumber: string | null;
    receivedDate: string;
    voidedAt: string | null;
    financials: {
      load: { id: string; loadNumber: string | null; customerName: string };
    };
  }>;
}

export type RemittanceBatchSummary = Omit<RemittanceBatchRow, "customer" | "payments">;

export async function invalidatePaymentViews(
  queryClient: QueryClient,
  financialsId?: string,
): Promise<void> {
  const invalidations: Promise<unknown>[] = [
    queryClient.invalidateQueries({ queryKey: loadsKey }),
    queryClient.invalidateQueries({ queryKey: customerArKey }),
    queryClient.invalidateQueries({ queryKey: customerCreditKeyRoot }),
    queryClient.invalidateQueries({ queryKey: inboxKey }),
    queryClient.invalidateQueries({ queryKey: reconEvidenceKey }),
    // Prefix invalidation refreshes every currently loaded batch. Reversal
    // requests intentionally carry only paymentId/financialsId, so the client
    // cannot otherwise know whether the reversed receipt belonged to a batch.
    queryClient.invalidateQueries({ queryKey: remittanceBatchesKeyRoot }),
  ];
  if (financialsId) {
    invalidations.push(
      queryClient.invalidateQueries({ queryKey: paymentHistoryKey(financialsId) }),
    );
  }
  await Promise.all([Promise.all(invalidations), invalidateOperationalAnalytics(queryClient)]);
}

export function useInvoicePayments(financialsId: string | null | undefined) {
  const id = financialsId ?? "";
  return useQuery<PaymentHistoryResponse>({
    queryKey: paymentHistoryKey(id),
    queryFn: () => requestJson<PaymentHistoryResponse>(
      `/api/payments?financialsId=${encodeURIComponent(id)}`,
    ),
    enabled: id.length > 0,
  });
}

export function usePostPayment() {
  const queryClient = useQueryClient();
  return useMutation<PaymentMutationResult, Error, PostPaymentVariables>({
    mutationFn: (input) => requestJson<PaymentMutationResult>("/api/payments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    onSettled: async (_data, _error, input) => {
      await invalidatePaymentViews(queryClient, input.financialsId);
    },
  });
}

export function useReversePayment() {
  const queryClient = useQueryClient();
  return useMutation<PaymentMutationResult, Error, ReversePaymentVariables>({
    mutationFn: (input) => requestJson<PaymentMutationResult>("/api/payments/void", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    onSettled: async (_data, _error, input) => {
      await invalidatePaymentViews(queryClient, input.financialsId);
    },
  });
}

export function useCreateRemittanceBatch() {
  const queryClient = useQueryClient();
  return useMutation<{
    batch: RemittanceBatchSummary;
    deduplicated: boolean;
  }, Error, CreateRemittanceBatchVariables>({
    mutationFn: (input) => requestJson<{
      batch: RemittanceBatchSummary;
      deduplicated: boolean;
    }>(
      "/api/payments/batches",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    ),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: remittanceBatchesKeyRoot });
    },
  });
}

export function useRemittanceBatch(batchId: string | null | undefined) {
  const id = batchId ?? "";
  return useQuery<{ batch: RemittanceBatchRow }>({
    queryKey: remittanceBatchKey(id),
    queryFn: () => requestJson<{ batch: RemittanceBatchRow }>(
      `/api/payments/batches/${encodeURIComponent(id)}`,
    ),
    enabled: id.length > 0,
  });
}
