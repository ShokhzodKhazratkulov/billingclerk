"use client";

/**
 * TanStack layer for the insurance register (SAF-3). Every mutation
 * invalidates, IN THIS ORDER: (1) the bound policy's key when there is one,
 * (2) insuranceKeyRoot — the list, the strip counts and the compliance
 * Expiring tab's attention rows all hang off it (C-4).
 * insurance-invalidation.test.ts pins the order.
 */
import { useMutation, useQuery, useQueryClient, type UseMutationOptions } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import type { PolicyStatus } from "@/lib/insurance/derive";
import type { CertificateHolder, PolicyCancelInput, PolicyCreateBody, PolicyUpdateBody } from "@/lib/insurance/validation";

export interface PolicyRow {
  id: string;
  coverageKind: string;
  insurerName: string;
  policyNumber: string;
  agentName: string | null;
  agentPhone: string | null;
  agentEmail: string | null;
  limitCents: number;
  aggregateLimitCents: number | null;
  deductibleCents: number | null;
  premiumCents: number | null;
  effectiveOn: string;
  expiresOn: string;
  cancelledOn: string | null;
  cancellationReason: string | null;
  certificateHolders: CertificateHolder[];
  notes: string | null;
  createdByEmail: string | null;
  createdAt: string;
  updatedAt: string;
  status: PolicyStatus;
}
export interface InsuranceCounts { active: number; expiringSoon: number; expired: number; cancelled: number; future: number; annualPremiumCents: number }
export interface PolicyListResult { items: PolicyRow[]; counts: InsuranceCounts; leadDays: number }

export const insuranceKeyRoot = ["insurance"] as const;
export const policiesKey = (filter: { coverageKind?: string; includeEnded?: boolean }) => [...insuranceKeyRoot, "list", filter] as const;
export const policyKey = (id: string) => [...insuranceKeyRoot, "policy", id] as const;
export const insuranceAttentionKey = [...insuranceKeyRoot, "attention"] as const;

export function usePolicies(filter: { coverageKind?: string; includeEnded?: boolean } = {}) {
  const p = new URLSearchParams();
  if (filter.coverageKind) p.set("coverageKind", filter.coverageKind);
  if (filter.includeEnded) p.set("includeEnded", "1");
  const qs = p.toString();
  return useQuery<PolicyListResult>({ queryKey: policiesKey(filter), queryFn: () => requestJson(`/api/safety/insurance${qs ? `?${qs}` : ""}`) });
}
export function usePolicy(id: string | null) {
  return useQuery<{ policy: PolicyRow }>({ queryKey: policyKey(id ?? ""), queryFn: () => requestJson(`/api/safety/insurance/${encodeURIComponent(id ?? "")}`), enabled: id !== null });
}
export function useInsuranceAttention() {
  return useQuery<{ items: PolicyRow[]; leadDays: number }>({ queryKey: insuranceAttentionKey, queryFn: () => requestJson("/api/safety/insurance/attention") });
}

type Extras<TData, TVars> = Omit<UseMutationOptions<TData, Error, TVars>, "mutationFn">;
const send = <T,>(url: string, method: string, body?: unknown) =>
  requestJson<T>(url, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });

function useInsuranceMutation<TData, TVars>(fn: (vars: TVars) => Promise<TData>, boundId: string | null, options?: Extras<TData, TVars>) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<TData, Error, TVars>({
    mutationFn: fn,
    onSuccess: (...args) => {
      if (boundId) qc.invalidateQueries({ queryKey: policyKey(boundId) });
      qc.invalidateQueries({ queryKey: insuranceKeyRoot });
      onSuccess?.(...args);
    },
    ...rest,
  });
}
export function useCreatePolicy(options?: Extras<{ policy: PolicyRow }, PolicyCreateBody>) {
  return useInsuranceMutation<{ policy: PolicyRow }, PolicyCreateBody>((body) => send("/api/safety/insurance", "POST", body), null, options);
}
export function useUpdatePolicy(id: string, options?: Extras<{ policy: PolicyRow }, PolicyUpdateBody>) {
  return useInsuranceMutation<{ policy: PolicyRow }, PolicyUpdateBody>((body) => send(`/api/safety/insurance/${encodeURIComponent(id)}`, "PATCH", body), id, options);
}
export function useCancelPolicy(id: string, options?: Extras<{ policy: PolicyRow }, PolicyCancelInput>) {
  return useInsuranceMutation<{ policy: PolicyRow }, PolicyCancelInput>((body) => send(`/api/safety/insurance/${encodeURIComponent(id)}/cancel`, "POST", body), id, options);
}
