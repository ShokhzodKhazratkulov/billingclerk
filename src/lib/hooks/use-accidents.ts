"use client";

import { validDateRange } from "@/lib/date-utils";

/** SAF-6 TanStack layer. Every mutation uses accident-keys.ts (C-4). */
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import type { AccidentRow } from "@/lib/accidents/register-view";
import type { SeedSkipReason } from "@/lib/accidents/vocabulary";
import type {
  AccidentCreateInput,
  AccidentFactPatch,
} from "@/lib/accidents/validation";
import {
  accidentKey,
  accidentListKey,
  invalidateAccidentCaches,
  type AccidentListFilters,
} from "./accident-keys";
import { requestJson } from "./request-json";

export type { AccidentListFilters } from "./accident-keys";
export interface AccidentListPage {
  items: AccidentRow[];
  nextCursor: string | null;
}

export interface AccidentResponse { accident: AccidentRow }

export interface SeedCargoClaimsResponse {
  created: Array<{
    claimId: string;
    claimNumber: string;
    vehicleId: string;
    linkedDamageIds: string[];
  }>;
  existing: Array<{
    claimId: string;
    claimNumber: string;
    vehicleId: string;
  }>;
  skipped: Array<{
    vehicleId: string;
    inspectionId: string | null;
    reason: SeedSkipReason;
    claimId?: string;
  }>;
  accident: { version: number };
}

export interface AttachPoliceReportResponse extends AccidentResponse {
  version: { id: string; filename: string | null };
}

export function accidentListHref(filters: AccidentListFilters): string {
  const params = new URLSearchParams();
  if (filters.driverId) params.set("driverId", filters.driverId);
  if (filters.truckId) params.set("truckId", filters.truckId);
  if (filters.loadId) params.set("loadId", filters.loadId);
  if (filters.tripId) params.set("tripId", filters.tripId);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.recordable != null) {
    params.set("recordable", filters.recordable ? "1" : "0");
  }
  if (filters.includeArchived) params.set("includeArchived", "1");
  if (filters.cursor) params.set("cursor", filters.cursor);
  params.set("take", String(filters.take ?? 100));
  return `/api/safety/accidents?${params.toString()}`;
}

export function accidentRegisterExportUrl(filters: {
  from?: string | null;
  to?: string | null;
  recordableOnly?: boolean;
} = {}): string {
  const params = new URLSearchParams();
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.recordableOnly === false) params.set("recordableOnly", "0");
  const query = params.toString();
  return `/api/safety/accidents/export${query ? `?${query}` : ""}`;
}

export function useAccidents(
  filters: AccidentListFilters = {},
  options?: { enabled?: boolean }
) {
  return useQuery<AccidentListPage>({
    queryKey: accidentListKey(filters),
    queryFn: () => requestJson<AccidentListPage>(accidentListHref(filters)),
    enabled: (options?.enabled ?? true) && validDateRange(filters.from, filters.to),
  });
}

export function useAccident(id: string | null | undefined) {
  return useQuery<AccidentResponse>({
    queryKey: accidentKey(id ?? ""),
    queryFn: () =>
      requestJson<AccidentResponse>(
        `/api/safety/accidents/${encodeURIComponent(id!)}`
      ),
    enabled: Boolean(id),
  });
}

type MutationExtras<TVars, TData> = Omit<
  UseMutationOptions<TData, Error, TVars>,
  "mutationFn"
>;

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

function useAccidentMutation<TVars, TData>(
  mutationFn: (vars: TVars) => Promise<TData>,
  effects: { seeded?: boolean; policeReport?: boolean } = {},
  options?: MutationExtras<TVars, TData>
) {
  const qc = useQueryClient();
  const { onSuccess, onError, onSettled, ...rest } = options ?? {};
  return useMutation<TData, Error, TVars>({
    mutationFn,
    onSuccess: (...args) => {
      onSuccess?.(...args);
    },
    onError: onError ?? ((error) => toast.error(error.message)),
    onSettled: async (...args) => {
      // A transaction may commit even when its response is lost. Refresh every
      // possibly touched family on both outcomes so the exact CAS row and any
      // durable receipt become visible before the operator retries (C-4/C-7).
      await invalidateAccidentCaches(qc, effects);
      await onSettled?.(...args);
    },
    ...rest,
  });
}

export function useCreateAccident(
  options?: MutationExtras<AccidentCreateInput, AccidentResponse>
) {
  return useAccidentMutation<AccidentCreateInput, AccidentResponse>(
    (body) =>
      requestJson<AccidentResponse>(
        "/api/safety/accidents",
        json("POST", body)
      ),
    {},
    options
  );
}

export interface UpdateAccidentInput extends AccidentFactPatch {
  expectedVersion: number;
}

export function useUpdateAccident(
  id: string,
  options?: MutationExtras<UpdateAccidentInput, AccidentResponse>
) {
  return useAccidentMutation<UpdateAccidentInput, AccidentResponse>(
    (body) =>
      requestJson<AccidentResponse>(
        `/api/safety/accidents/${encodeURIComponent(id)}`,
        json("PATCH", { action: "update", ...body })
      ),
    {},
    options
  );
}

export function useArchiveAccident(
  id: string,
  options?: MutationExtras<
    { expectedVersion: number; archived: boolean },
    AccidentResponse
  >
) {
  return useAccidentMutation<
    { expectedVersion: number; archived: boolean },
    AccidentResponse
  >(
    ({ expectedVersion, archived }) =>
      requestJson<AccidentResponse>(
        `/api/safety/accidents/${encodeURIComponent(id)}`,
        json("PATCH", {
          action: archived ? "archive" : "restore",
          expectedVersion,
        })
      ),
    {},
    options
  );
}

export function useSeedCargoClaims(
  id: string,
  options?: MutationExtras<
    { expectedVersion: number },
    SeedCargoClaimsResponse
  >
) {
  return useAccidentMutation<
    { expectedVersion: number },
    SeedCargoClaimsResponse
  >(
    (body) =>
      requestJson<SeedCargoClaimsResponse>(
        `/api/safety/accidents/${encodeURIComponent(id)}/seed-claim`,
        json("POST", body)
      ),
    { seeded: true },
    options
  );
}

export function useAttachPoliceReport(
  id: string,
  options?: MutationExtras<
    { file: File; expectedVersion: number },
    AttachPoliceReportResponse
  >
) {
  return useAccidentMutation<
    { file: File; expectedVersion: number },
    AttachPoliceReportResponse
  >(
    ({ file, expectedVersion }) => {
      const body = new FormData();
      body.append("file", file);
      body.append("expectedVersion", String(expectedVersion));
      return requestJson<AttachPoliceReportResponse>(
        `/api/safety/accidents/${encodeURIComponent(id)}/police-report`,
        { method: "POST", body }
      );
    },
    { policeReport: true },
    options
  );
}
