"use client";

/**
 * TanStack Query layer for claims (spec §4.1). Every read/write goes through
 * `requestJson` (res.ok enforced) and EVERY mutation invalidates through
 * `invalidateClaimCaches` (C-4: claims + loads + inspection + accident
 * families, never settlements) — `claim-invalidation.test.ts` asserts the exact set and
 * that every mutation hook is wired through the one wrapper.
 *
 * Money leaves this layer as the user typed it (dollarish); the route
 * converts once. `expectedVersion` rides every mutation (optimistic lock).
 */
import { useMutation, useQuery, useQueryClient, type UseMutationOptions } from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import type { ClaimDetailResponse, ClaimListPage } from "@/lib/claims/claim-dto";
import { requestJson } from "./request-json";
import { claimKey, claimListKey, invalidateClaimCaches, type ClaimListFilters } from "./claim-keys";

export type { ClaimListFilters } from "./claim-keys";

function listUrl(filters: ClaimListFilters): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v) params.set(k, String(v));
  const qs = params.toString();
  return `/api/claims${qs ? `?${qs}` : ""}`;
}

export function useClaims(filters: ClaimListFilters, options?: { enabled?: boolean }) {
  return useQuery<ClaimListPage>({
    queryKey: claimListKey(filters),
    queryFn: () => requestJson<ClaimListPage>(listUrl(filters)),
    enabled: options?.enabled ?? true,
  });
}

export function useClaim(id: string | null | undefined) {
  return useQuery<ClaimDetailResponse>({
    queryKey: claimKey(id ?? ""),
    queryFn: () => requestJson<ClaimDetailResponse>(`/api/claims/${encodeURIComponent(id!)}`),
    enabled: Boolean(id),
  });
}

type MutationExtras<TVars, TData> = Omit<UseMutationOptions<TData, Error, TVars>, "mutationFn">;

/** The ONE wiring every claim mutation shares (C-4). */
function useClaimMutation<TVars, TData>(
  mutationFn: (vars: TVars) => Promise<TData>,
  options?: MutationExtras<TVars, TData>
) {
  const qc = useQueryClient();
  const { onSuccess, onError, onSettled, ...rest } = options ?? {};
  return useMutation<TData, Error, TVars>({
    mutationFn,
    onSuccess: (...args) => {
      onSuccess?.(...args);
    },
    onError: onError ?? ((e) => toast.error(e.message)),
    onSettled: async (...args) => {
      // A claim transaction may commit even when the response is lost. Always
      // refresh claim, load, inspection and accident projections before retry.
      await invalidateClaimCaches(qc);
      await onSettled?.(...args);
    },
    ...rest,
  });
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export interface CreateClaimInput {
  requestId: string;
  claimType: string;
  loadId?: string | null;
  inspectionId?: string | null;
  vehicleId?: string | null;
  customerId?: string | null;
  accidentId?: string | null;
  incidentDate?: string | null;
  reportedDate?: string | null;
  description?: string | null;
  claimedAmountCents: string | number;
  reserveAmountCents?: string | number | null;
  deductibleCents?: string | number | null;
  insurerName?: string | null;
  policyNumber?: string | null;
  insurerClaimNumber?: string | null;
  adjusterName?: string | null;
  adjusterPhone?: string | null;
  adjusterEmail?: string | null;
}
export interface CreateClaimResult {
  claim: { id: string; claimNumber: string; version: number };
  replayed: boolean;
}

export function useCreateClaim(options?: MutationExtras<CreateClaimInput, CreateClaimResult>) {
  return useClaimMutation<CreateClaimInput, CreateClaimResult>(
    (input) => requestJson<CreateClaimResult>("/api/claims", json("POST", input)),
    options
  );
}

export interface UpdateClaimInput {
  expectedVersion: number;
  description?: string | null;
  incidentDate?: string | null;
  reportedDate?: string | null;
  claimedAmountCents?: string | number | null;
  reserveAmountCents?: string | number | null;
  deductibleCents?: string | number | null;
  customerId?: string | null;
  accidentId?: string | null;
  insurerName?: string | null;
  policyNumber?: string | null;
  insurerClaimNumber?: string | null;
  adjusterName?: string | null;
  adjusterPhone?: string | null;
  adjusterEmail?: string | null;
}
type ClaimResponse = { claim: { id: string; version: number; status: string } };

export function useUpdateClaim(id: string, options?: MutationExtras<UpdateClaimInput, ClaimResponse>) {
  return useClaimMutation<UpdateClaimInput, ClaimResponse>(
    (input) => requestJson<ClaimResponse>(`/api/claims/${encodeURIComponent(id)}`, json("PATCH", { action: "update", ...input })),
    options
  );
}

export interface TransitionClaimInput {
  expectedVersion: number;
  to: string;
  approvedAmountCents?: string | number | null;
  reason?: string | null;
}

export function useTransitionClaim(id: string, options?: MutationExtras<TransitionClaimInput, ClaimResponse>) {
  return useClaimMutation<TransitionClaimInput, ClaimResponse>(
    (input) => requestJson<ClaimResponse>(`/api/claims/${encodeURIComponent(id)}`, json("PATCH", { action: "transition", ...input })),
    options
  );
}

type VersionResponse = { claim: { version: number } };

export function useLinkDamages(id: string, options?: MutationExtras<{ expectedVersion: number; damageIds: string[] }, VersionResponse>) {
  return useClaimMutation<{ expectedVersion: number; damageIds: string[] }, VersionResponse>(
    (input) => requestJson<VersionResponse>(`/api/claims/${encodeURIComponent(id)}/damages`, json("POST", input)),
    options
  );
}

export function useUnlinkDamage(id: string, options?: MutationExtras<{ expectedVersion: number; damageId: string }, VersionResponse>) {
  return useClaimMutation<{ expectedVersion: number; damageId: string }, VersionResponse>(
    ({ expectedVersion, damageId }) =>
      requestJson<VersionResponse>(
        `/api/claims/${encodeURIComponent(id)}/damages?damageId=${encodeURIComponent(damageId)}&expectedVersion=${expectedVersion}`,
        { method: "DELETE" }
      ),
    options
  );
}

export interface LinkDetailInput {
  expectedVersion: number;
  damageId: string;
  estimateCents?: string | number | null;
  repairVendor?: string | null;
}

export function useUpdateLinkDetails(id: string, options?: MutationExtras<LinkDetailInput, VersionResponse>) {
  return useClaimMutation<LinkDetailInput, VersionResponse>(
    (input) => requestJson<VersionResponse>(`/api/claims/${encodeURIComponent(id)}/damages`, json("PATCH", input)),
    options
  );
}

export function useUploadRepairInvoice(
  id: string,
  options?: MutationExtras<{ expectedVersion: number; damageId: string; file: File }, VersionResponse>
) {
  return useClaimMutation<{ expectedVersion: number; damageId: string; file: File }, VersionResponse>(
    ({ expectedVersion, damageId, file }) => {
      const body = new FormData();
      body.append("file", file);
      body.append("damageId", damageId);
      body.append("expectedVersion", String(expectedVersion));
      return requestJson<VersionResponse>(`/api/claims/${encodeURIComponent(id)}/damages/upload`, { method: "POST", body });
    },
    options
  );
}

export interface AddClaimCostInput {
  expectedVersion: number;
  category: string;
  direction: string;
  amountCents: string | number;
  description: string;
  vendor?: string | null;
  incurredOn?: string | null;
}

export function useAddClaimCost(id: string, options?: MutationExtras<AddClaimCostInput, VersionResponse>) {
  return useClaimMutation<AddClaimCostInput, VersionResponse>(
    (input) => requestJson<VersionResponse>(`/api/claims/${encodeURIComponent(id)}/costs`, json("POST", input)),
    options
  );
}

export function useVoidClaimCost(id: string, options?: MutationExtras<{ expectedVersion: number; costId: string; reason: string }, VersionResponse>) {
  return useClaimMutation<{ expectedVersion: number; costId: string; reason: string }, VersionResponse>(
    (input) => requestJson<VersionResponse>(`/api/claims/${encodeURIComponent(id)}/costs`, json("PATCH", { action: "void", ...input })),
    options
  );
}

export function claimPacketUrl(id: string): string {
  return `/api/claims/${encodeURIComponent(id)}/packet`;
}

export function claimInvoiceUrl(id: string, damageId: string): string {
  return `/api/claims/${encodeURIComponent(id)}/damages/upload?damageId=${encodeURIComponent(damageId)}`;
}
