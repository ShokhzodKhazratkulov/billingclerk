"use client";

/**
 * TanStack layer for the drug & alcohol register (SAF-7). Every mutation
 * invalidates, IN THIS ORDER: (1) the bound test's key when there is one,
 * (2) daKeyRoot — tests, pool AND the per-driver status hang off it, because
 * a result or an enrolment changes the verdict column (C-4). Nothing else
 * reads this register. drug-alcohol-invalidation.test.ts pins the order.
 */
import { useMutation, useQuery, useQueryClient, type UseMutationOptions } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import type { DaDriverStatus } from "@/lib/drug-alcohol/status";
import type { DaEnrollInput, DaMembershipUpdateBody, DaTestCreateBody, DaTestListQuery, DaTestUpdateBody } from "@/lib/drug-alcohol/validation";

export interface DaTestRow {
  id: string;
  driverId: string;
  testType: string;
  substance: string;
  orderedOn: string;
  collectedOn: string | null;
  result: string;
  resultOn: string | null;
  accidentId: string | null;
  ccfNumber: string | null;
  collectionSite: string | null;
  mroName: string | null;
  notes: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  createdByEmail: string | null;
  createdAt: string;
  updatedAt: string;
  driver: { id: string; name: string };
  accident: { id: string; accidentNumber: string } | null;
}
export interface DaMembershipRow {
  id: string;
  driverId: string;
  consortiumName: string;
  enrolledOn: string;
  removedOn: string | null;
  removalReason: string | null;
  notes: string | null;
  createdAt: string;
  driver: { id: string; name: string };
}
export interface DaDriverStatusRow extends DaDriverStatus { driverId: string; driverName: string; driverStatus: string }
export interface DaStatusSummary {
  drivers: DaDriverStatusRow[];
  counts: { cleared: number; attention: number; notCleared: number; enrolled: number; pending: number };
}

export const daKeyRoot = ["drug-alcohol"] as const;
export const daTestsKey = (filter: Partial<DaTestListQuery>) => [...daKeyRoot, "tests", filter] as const;
export const daTestKey = (id: string) => [...daKeyRoot, "test", id] as const;
export const daPoolKey = (includeRemoved: boolean) => [...daKeyRoot, "pool", includeRemoved] as const;
export const daStatusKey = [...daKeyRoot, "status"] as const;

type Filter = { driverId?: string; testType?: string; result?: string; from?: string; to?: string; includeVoided?: boolean };
function qs(filter: Filter): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(filter)) { if (v === undefined || v === "" || v === false) continue; p.set(k, v === true ? "1" : String(v)); }
  const s = p.toString();
  return s ? `?${s}` : "";
}

export function useDaTests(filter: Filter = {}) {
  return useQuery<{ items: DaTestRow[]; nextCursor: string | null }>({ queryKey: daTestsKey(filter as Partial<DaTestListQuery>), queryFn: () => requestJson(`/api/safety/drug-alcohol/tests${qs(filter)}`) });
}
export function useDaTest(id: string | null) {
  return useQuery<{ test: DaTestRow }>({ queryKey: daTestKey(id ?? ""), queryFn: () => requestJson(`/api/safety/drug-alcohol/tests/${encodeURIComponent(id ?? "")}`), enabled: id !== null });
}
export function useDaPool(includeRemoved = false) {
  return useQuery<{ items: DaMembershipRow[] }>({ queryKey: daPoolKey(includeRemoved), queryFn: () => requestJson(`/api/safety/drug-alcohol/pool${includeRemoved ? "?includeRemoved=1" : ""}`) });
}
export function useDaStatus() {
  return useQuery<DaStatusSummary>({ queryKey: daStatusKey, queryFn: () => requestJson("/api/safety/drug-alcohol/status") });
}

type Extras<TData, TVars> = Omit<UseMutationOptions<TData, Error, TVars>, "mutationFn">;
const send = <T,>(url: string, method: string, body?: unknown) =>
  requestJson<T>(url, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });

function useDaMutation<TData, TVars>(fn: (vars: TVars) => Promise<TData>, boundId: string | null, options?: Extras<TData, TVars>) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<TData, Error, TVars>({
    mutationFn: fn,
    onSuccess: (...args) => {
      if (boundId) qc.invalidateQueries({ queryKey: daTestKey(boundId) });
      qc.invalidateQueries({ queryKey: daKeyRoot });
      onSuccess?.(...args);
    },
    ...rest,
  });
}

export function useCreateDaTest(options?: Extras<{ test: DaTestRow }, DaTestCreateBody>) {
  return useDaMutation<{ test: DaTestRow }, DaTestCreateBody>((body) => send("/api/safety/drug-alcohol/tests", "POST", body), null, options);
}
export function useUpdateDaTest(id: string, options?: Extras<{ test: DaTestRow }, DaTestUpdateBody>) {
  return useDaMutation<{ test: DaTestRow }, DaTestUpdateBody>((body) => send(`/api/safety/drug-alcohol/tests/${encodeURIComponent(id)}`, "PATCH", body), id, options);
}
export function useVoidDaTest(id: string, options?: Extras<{ test: DaTestRow }, { reason: string }>) {
  return useDaMutation<{ test: DaTestRow }, { reason: string }>((body) => send(`/api/safety/drug-alcohol/tests/${encodeURIComponent(id)}`, "DELETE", body), id, options);
}
export function useEnrollDaDriver(options?: Extras<{ membership: DaMembershipRow }, DaEnrollInput>) {
  return useDaMutation<{ membership: DaMembershipRow }, DaEnrollInput>((body) => send("/api/safety/drug-alcohol/pool", "POST", body), null, options);
}
export function useUpdateDaMembership(options?: Extras<{ membership: DaMembershipRow }, { id: string; patch: DaMembershipUpdateBody }>) {
  return useDaMutation<{ membership: DaMembershipRow }, { id: string; patch: DaMembershipUpdateBody }>((v) => send(`/api/safety/drug-alcohol/pool/${encodeURIComponent(v.id)}`, "PATCH", v.patch), null, options);
}
