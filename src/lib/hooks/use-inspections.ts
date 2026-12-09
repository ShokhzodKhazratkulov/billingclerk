"use client";

/**
 * TanStack Query data layer for eBOL load inspections (org side). Same shape
 * as use-deductions.ts: every read/write routes through `requestJson` (res.ok
 * → thrown Error, so onError always fires) and every mutation invalidates the
 * whole ["load-inspection"] key family on success (C-4 — a mint/void/revoke
 * changes chip state, counts, and link liveness for its load's section).
 *
 * The PUBLIC capture page does NOT use these hooks — it is sessionless and
 * talks to /api/inspect/* with direct requestJson calls.
 */
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import { requestJson } from "./request-json";
import type { InspectionPhase, InspectionStatus } from "@/lib/inspection-shared";
import type { InspectionIndexPage, InspectionIndexRow } from "@/lib/inspection-index-shared";

// ---------------------------------------------------------------------------
// Query keys
// ---------------------------------------------------------------------------

export const inspectionKeyRoot = ["load-inspection"] as const;
export const inspectionKey = (loadId: string, vehicleId?: string | null) =>
  [...inspectionKeyRoot, loadId, vehicleId ?? null] as const;

export interface InspectionIndexFilters {
  status?: InspectionStatus;
  driverId?: string;
  loadId?: string;
  includeVoided?: boolean;
  take?: number;
}

export function inspectionIndexKey(filters: InspectionIndexFilters) {
  return [
    ...inspectionKeyRoot,
    "index",
    filters.status ?? null,
    filters.driverId ?? null,
    filters.loadId ?? null,
    Boolean(filters.includeVoided),
    filters.take ?? 100,
  ] as const;
}

export function inspectionIndexUrl(
  filters: InspectionIndexFilters,
  cursor?: string | null
): string {
  const params = new URLSearchParams({ take: String(filters.take ?? 100) });
  if (filters.status) params.set("status", filters.status);
  if (filters.driverId) params.set("driverId", filters.driverId);
  if (filters.loadId) params.set("loadId", filters.loadId);
  if (filters.includeVoided) params.set("includeVoided", "1");
  if (cursor) params.set("cursor", cursor);
  return `/api/inspections?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// Read shape — GET /api/loads/inspections?loadId= (lean row + counts + link
// liveness; token VALUES never appear here, only the minting POST returns one).
// ---------------------------------------------------------------------------

export interface LoadInspectionSummary {
  id: string;
  loadId: string;
  vehicleId: string | null;
  status: string;
  pickupSignedAt: string | null;
  deliverySignedAt: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
  photoCounts: Record<InspectionPhase, number>;
  damageCounts: Record<InspectionPhase, number>;
  activeTokens: Record<InspectionPhase, boolean>;
}

/** The lean inspection returned by the minting POST (no counts/liveness). */
export interface LoadInspectionLean {
  id: string;
  loadId: string;
  status: string;
  pickupSignedAt: string | null;
  deliverySignedAt: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** useLoadInspection(loadId) — the load's active (non-voided) inspection, or
 *  null. Lazy by default via options.enabled (the drawer section fetches only
 *  once expanded, HistorySection precedent). */
export function useLoadInspection(
  loadId: string | null | undefined,
  options?: { enabled?: boolean; vehicleId?: string | null }
) {
  return useQuery<LoadInspectionSummary | null>({
    queryKey: inspectionKey(loadId ?? "", options?.vehicleId),
    queryFn: async () => {
      const res = await requestJson<{ inspection: LoadInspectionSummary | null }>(
        `/api/loads/inspections?loadId=${encodeURIComponent(loadId ?? "")}&vehicleId=${encodeURIComponent(options?.vehicleId ?? "")}`
      );
      return res.inspection;
    },
    enabled: (options?.enabled ?? true) && !!loadId,
  });
}

/** Cursor-aware org-wide inspection index. Pages flatten in the component. */
export function useInspectionIndex(filters: InspectionIndexFilters) {
  return useInfiniteQuery({
    queryKey: inspectionIndexKey(filters),
    queryFn: ({ pageParam }) =>
      requestJson<InspectionIndexPage>(inspectionIndexUrl(filters, pageParam)),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

const MAX_INSPECTION_EXPORT_ROWS = 5_000;

/** Fetch every filtered cursor page for a truthful client-side CSV export. */
export async function fetchAllInspectionRows(
  filters: InspectionIndexFilters
): Promise<InspectionIndexRow[]> {
  const rows: InspectionIndexRow[] = [];
  let cursor: string | null = null;
  do {
    const page: InspectionIndexPage = await requestJson<InspectionIndexPage>(
      inspectionIndexUrl({ ...filters, take: 100 }, cursor)
    );
    rows.push(...page.rows);
    cursor = page.nextCursor;
    // Hard cap, checked BEFORE fetching another page: >cap rows collected, or
    // exactly at cap with more pages pending, both mean the filtered set
    // exceeds the export limit — stop without overshooting a page.
    if (rows.length > MAX_INSPECTION_EXPORT_ROWS || (cursor && rows.length >= MAX_INSPECTION_EXPORT_ROWS)) {
      throw new Error("Inspection export is limited to 5,000 rows. Narrow the filters and retry.");
    }
  } while (cursor);
  return rows;
}

// ---------------------------------------------------------------------------
// Mutations — invalidate the whole key family, toast on error by default.
// ---------------------------------------------------------------------------

type MutationExtras<TVars, TData> = Omit<UseMutationOptions<TData, Error, TVars>, "mutationFn">;

function useInvalidatingMutation<TVars, TData>(
  mutationFn: (vars: TVars) => Promise<TData>,
  options?: MutationExtras<TVars, TData>
) {
  const qc = useQueryClient();
  const { onSuccess, onError, ...rest } = options ?? {};
  return useMutation<TData, Error, TVars>({
    mutationFn,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: inspectionKeyRoot });
      onSuccess?.(...args);
    },
    onError: onError ?? ((e) => toast.error(e.message)),
    ...rest,
  });
}

export interface SendInspectionInput {
  loadId: string;
  vehicleId?: string;
  phase: InspectionPhase;
}

/** The send route's success payload — no token/URL ever appears here (S5: the
 *  TMA mints its own capture token on demand; this route only confirms the DM
 *  went out). `sentTo` is the driver's display name for the success toast. */
export interface SendInspectionResult {
  ok: true;
  sentTo: string;
  at: string;
}

/** useSendInspection — POST /api/loads/inspections/send. DMs the load's linked
 *  driver a Telegram button that opens the Mini App on this load (S5 retires
 *  the old copy-link mint in favor of this). Errors (no driver assigned, driver
 *  not Telegram-connected, Telegram send failure) carry the server's actionable
 *  message verbatim — the caller renders it as-is rather than a generic toast. */
export function useSendInspection(
  options?: MutationExtras<SendInspectionInput, SendInspectionResult>
) {
  return useInvalidatingMutation<SendInspectionInput, SendInspectionResult>(
    (data) =>
      requestJson<SendInspectionResult>("/api/loads/inspections/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
    options
  );
}

export interface VoidInspectionInput {
  id: string;
  voidReason: string;
}

/** useVoidInspection — PATCH {id, action:"void", voidReason} (terminal;
 *  revokes every live link server-side). */
export function useVoidInspection(options?: MutationExtras<VoidInspectionInput, { ok: true }>) {
  return useInvalidatingMutation<VoidInspectionInput, { ok: true }>(
    (data) =>
      requestJson<{ ok: true }>("/api/loads/inspections", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...data, action: "void" }),
      }),
    options
  );
}

export interface RevokeInspectionTokenInput {
  id: string;
  phase: InspectionPhase;
}

/** useRevokeInspectionToken — DELETE ?id=&phase= (kills the phase's live links;
 *  the inspection itself is untouched). */
export function useRevokeInspectionToken(
  options?: MutationExtras<RevokeInspectionTokenInput, { ok: boolean; revoked: number }>
) {
  return useInvalidatingMutation<RevokeInspectionTokenInput, { ok: boolean; revoked: number }>(
    ({ id, phase }) =>
      requestJson<{ ok: boolean; revoked: number }>(
        `/api/loads/inspections?id=${encodeURIComponent(id)}&phase=${encodeURIComponent(phase)}`,
        { method: "DELETE" }
      ),
    options
  );
}
