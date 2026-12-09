"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import type {
  FactorCreateInput,
  FactorUpdateInput,
  FactorWire,
} from "@/lib/factoring/factor-vocabulary";
import { requestJson } from "@/lib/hooks/request-json";
import { loadsKey } from "@/lib/hooks/load-keys";
import {
  invoiceDocumentKeyRoot,
  invoiceEmailPreviewKeyRoot,
} from "@/lib/hooks/invoice-document-keys";
import { customerArKey } from "@/lib/hooks/use-payments";
import { invoiceDeliveriesKey } from "@/lib/hooks/use-invoice-resend";

export const factorsKeyRoot = ["factors"] as const;
export const factorsKey = (includeArchived: boolean) =>
  [...factorsKeyRoot, { includeArchived }] as const;

export interface FactorAssignmentResponse {
  assignment: {
    financialsId: string;
    loadId: string;
    assignedFactor: FactorWire | null;
  };
}

export async function invalidateFactorDocuments(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: factorsKeyRoot }),
    queryClient.invalidateQueries({ queryKey: loadsKey }),
    queryClient.invalidateQueries({ queryKey: customerArKey }),
    queryClient.invalidateQueries({ queryKey: invoiceDocumentKeyRoot }),
    queryClient.invalidateQueries({ queryKey: invoiceEmailPreviewKeyRoot }),
    queryClient.invalidateQueries({ queryKey: invoiceDeliveriesKey }),
  ]);
}

export function useFactors(includeArchived = false) {
  return useQuery<FactorWire[]>({
    queryKey: factorsKey(includeArchived),
    queryFn: async () => {
      const response = await requestJson<{ factors: FactorWire[] }>(
        `/api/factors${includeArchived ? "?archived=1" : ""}`,
      );
      return response.factors;
    },
  });
}

export function useCreateFactor() {
  const queryClient = useQueryClient();
  return useMutation<{ factor: FactorWire }, Error, FactorCreateInput>({
    mutationFn: (input) => requestJson("/api/factors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: factorsKeyRoot });
    },
  });
}

export function useUpdateFactor() {
  const queryClient = useQueryClient();
  return useMutation<{ factor: FactorWire }, Error, FactorUpdateInput>({
    mutationFn: (input) => requestJson("/api/factors", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    // A master-data edit can change every assigned invoice's payment target.
    // Reconcile on settled outcome because a lost response can follow COMMIT.
    onSettled: async () => invalidateFactorDocuments(queryClient),
  });
}

export function useUploadFactorStamp() {
  const queryClient = useQueryClient();
  return useMutation<{ factor: FactorWire }, Error, { factorId: string; file: File }>({
    mutationFn: ({ factorId, file }) => {
      const body = new FormData();
      body.set("file", file);
      return requestJson(`/api/factors/${encodeURIComponent(factorId)}/stamp`, {
        method: "POST",
        body,
      });
    },
    onSettled: async () => invalidateFactorDocuments(queryClient),
  });
}

export function useAssignFactor() {
  const queryClient = useQueryClient();
  return useMutation<
    FactorAssignmentResponse,
    Error,
    { financialsId: string; factorId: string; loadId: string }
  >({
    mutationFn: ({ financialsId, factorId }) => requestJson("/api/factors/assign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ financialsId, factorId }),
    }),
    onSettled: async () => invalidateFactorDocuments(queryClient),
  });
}

export function useReleaseFactor() {
  const queryClient = useQueryClient();
  return useMutation<
    FactorAssignmentResponse,
    Error,
    { financialsId: string; loadId: string }
  >({
    mutationFn: ({ financialsId }) => requestJson("/api/factors/release", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ financialsId }),
    }),
    onSettled: async () => invalidateFactorDocuments(queryClient),
  });
}
