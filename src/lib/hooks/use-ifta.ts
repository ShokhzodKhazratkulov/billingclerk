"use client";

/**
 * TanStack layer for the IFTA worksheet (Wave D). Mutations invalidate the
 * ifta root (entries + worksheet for every quarter); fuel mutations already
 * refresh fleet-economics and the worksheet reads fuel live per request
 * (staleTime 0 on the worksheet) — C-4.
 */
import { useMutation, useQuery, useQueryClient, type UseMutationOptions } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import { iftaKeyRoot } from "./operational-analytics-keys";
import type { Worksheet } from "@/lib/ifta/derive";
import type { IftaEntryUpsertBody } from "@/lib/ifta/validation";
import type { QuarterKey } from "@/lib/ifta/vocabulary";

export { iftaKeyRoot };

export interface IftaEntryRow { id: string; truckId: string; quarter: string; jurisdiction: string; totalMiles: number; source: string | null; truck: { id: string; unitNumber: string } }
export interface IftaWorksheetResponse extends Worksheet { trucks: Array<{ id: string; unitNumber: string }> }

export const iftaEntriesKey = (quarter: string) => [...iftaKeyRoot, "entries", quarter] as const;
export const iftaWorksheetKey = (quarter: string) => [...iftaKeyRoot, "worksheet", quarter] as const;

export function useIftaEntries(quarter: QuarterKey) {
  return useQuery<{ items: IftaEntryRow[] }>({ queryKey: iftaEntriesKey(quarter), queryFn: () => requestJson(`/api/fleet/ifta/entries?quarter=${encodeURIComponent(quarter)}`) });
}
export function useIftaWorksheet(quarter: QuarterKey) {
  return useQuery<IftaWorksheetResponse>({ queryKey: iftaWorksheetKey(quarter), queryFn: () => requestJson(`/api/fleet/ifta/worksheet?quarter=${encodeURIComponent(quarter)}`), staleTime: 0 });
}

type Extras<TData, TVars> = Omit<UseMutationOptions<TData, Error, TVars>, "mutationFn">;
const send = <T,>(method: string, body: unknown) => requestJson<T>("/api/fleet/ifta/entries", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
function useIftaMutation<TData, TVars>(fn: (v: TVars) => Promise<TData>, options?: Extras<TData, TVars>) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<TData, Error, TVars>({ mutationFn: fn, onSuccess: (...args) => { qc.invalidateQueries({ queryKey: iftaKeyRoot }); onSuccess?.(...args); }, ...rest });
}
export function useUpsertIftaEntry(options?: Extras<{ entry: IftaEntryRow }, IftaEntryUpsertBody>) {
  return useIftaMutation<{ entry: IftaEntryRow }, IftaEntryUpsertBody>((body) => send("PUT", body), options);
}
export function useDeleteIftaEntry(options?: Extras<{ ok: true }, { id: string }>) {
  return useIftaMutation<{ ok: true }, { id: string }>((body) => send("DELETE", body), options);
}
