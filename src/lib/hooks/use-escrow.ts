"use client";

/**
 * TanStack layer for driver escrow (ACC-8). Every mutation invalidates the
 * driver's escrow key; the settlement draft reads the account live on
 * creation, so nothing else caches it (C-4).
 */
import { useMutation, useQuery, useQueryClient, type UseMutationOptions } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import type { EscrowReleaseInput, EscrowStatusInput, EscrowUpsertInput } from "@/lib/escrow/validation";

export interface EscrowAccountRow {
  id: string;
  driverId: string;
  targetCents: number;
  perSettlementCents: number;
  status: string;
  pendingReleaseCents: number;
  pendingReleaseReason: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface EscrowLedgerRow { lineId: string; settlementId: string; statementNumber: number | null; periodEnd: string; settlementStatus: string; sourceType: string; amountCents: number; label: string }
export interface EscrowSummary { account: EscrowAccountRow | null; balanceCents: number; contributedCents: number; releasedCents: number; ledger: EscrowLedgerRow[] }

export const escrowKeyRoot = ["escrow"] as const;
export const escrowKey = (driverId: string) => [...escrowKeyRoot, driverId] as const;

export function useEscrow(driverId: string) {
  return useQuery<EscrowSummary>({ queryKey: escrowKey(driverId), queryFn: () => requestJson(`/api/drivers/${encodeURIComponent(driverId)}/escrow`) });
}

type Extras<TData, TVars> = Omit<UseMutationOptions<TData, Error, TVars>, "mutationFn">;
const send = <T,>(url: string, method: string, body?: unknown) =>
  requestJson<T>(url, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
function useEscrowMutation<TData, TVars>(driverId: string, fn: (vars: TVars) => Promise<TData>, options?: Extras<TData, TVars>) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<TData, Error, TVars>({ mutationFn: fn, onSuccess: (...args) => { qc.invalidateQueries({ queryKey: escrowKey(driverId) }); onSuccess?.(...args); }, ...rest });
}
type AccountResponse = { account: EscrowAccountRow };
export function useUpsertEscrow(driverId: string, options?: Extras<AccountResponse, EscrowUpsertInput>) {
  return useEscrowMutation<AccountResponse, EscrowUpsertInput>(driverId, (body) => send(`/api/drivers/${encodeURIComponent(driverId)}/escrow`, "PUT", body), options);
}
export function useRequestEscrowRelease(driverId: string, options?: Extras<AccountResponse, EscrowReleaseInput>) {
  return useEscrowMutation<AccountResponse, EscrowReleaseInput>(driverId, (body) => send(`/api/drivers/${encodeURIComponent(driverId)}/escrow/release`, "POST", body), options);
}
export function useCancelEscrowRelease(driverId: string, options?: Extras<AccountResponse, void>) {
  return useEscrowMutation<AccountResponse, void>(driverId, () => send(`/api/drivers/${encodeURIComponent(driverId)}/escrow/release`, "DELETE"), options);
}
export function useSetEscrowStatus(driverId: string, options?: Extras<AccountResponse, EscrowStatusInput>) {
  return useEscrowMutation<AccountResponse, EscrowStatusInput>(driverId, (body) => send(`/api/drivers/${encodeURIComponent(driverId)}/escrow/status`, "PATCH", body), options);
}
