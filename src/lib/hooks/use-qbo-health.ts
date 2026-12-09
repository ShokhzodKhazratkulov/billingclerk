"use client";

/**
 * TanStack Query data layer for the QBO sync-health card (P2-4, Settings → API &
 * Integrations). CLIENT-SAFE ONLY (defect class C-8): this file must import
 * NOTHING from src/lib/qbo/* or any other server module (those pull in
 * withOrg → db/pg and break the client bundle with "Can't resolve 'dns'/'fs'" —
 * tsc/vitest stay green, only `npm run build` catches it). The response shapes
 * below are hand-mirrored from src/lib/qbo/sync-health.ts's SyncHealth /
 * SyncHealthInvoiceRow / SyncHealthBillRow types — NOT imported from there —
 * with Date fields retyped as `string | null` since they cross the wire as JSON.
 *
 * Same house pattern as use-deductions.ts: every read/write routes through
 * requestJson (res.ok enforced → thrown Error, so onError always fires), and
 * every mutation invalidates qboHealthKey on success (C-4).
 */
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import { requestJson } from "./request-json";

// ---------------------------------------------------------------------------
// Query key
// ---------------------------------------------------------------------------

export const qboHealthKey = ["qbo-sync-health"] as const;

// ---------------------------------------------------------------------------
// Read shapes — mirror GET /api/qbo/sync-health. Dates are string|null (ISO),
// not Date, since they arrive as JSON.
// ---------------------------------------------------------------------------

export interface QboSyncHealthInvoiceRow {
  id: string;
  loadId: string;
  loadNumber: string | null;
  customerName: string;
  qboLastError: string | null;
  qboAttempts: number;
  qboNextAttemptAt: string | null;
  qboSyncedAt: string | null;
  deadLettered: boolean;
}

export interface QboSyncHealthBillRow {
  id: string;
  statementNumber: number | null;
  payrollId: string | null;
  driverName: string;
  qboLastError: string | null;
  qboAttempts: number;
  qboNextAttemptAt: string | null;
  qboSyncedAt: string | null;
  deadLettered: boolean;
}

export interface QboSyncHealthCounts {
  invoiceErrors: number;
  billErrors: number;
  deadLettered: number;
}

/** GET /api/qbo/sync-health response. `configured:false` = dormant org (no app
 *  OAuth creds) — invoices/bills are always [] in that case. */
export interface QboSyncHealth {
  configured: boolean;
  invoices: QboSyncHealthInvoiceRow[];
  bills: QboSyncHealthBillRow[];
  counts: QboSyncHealthCounts;
}

// ---------------------------------------------------------------------------
// Write payloads — mirror qboRetrySchema in validation.ts.
// ---------------------------------------------------------------------------

export interface QboRetryInput {
  entity: "invoice" | "bill";
  id: string;
}

type MutationExtras<TVars, TData> = Omit<
  UseMutationOptions<TData, Error, TVars>,
  "mutationFn"
>;

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

/** useQboSyncHealth — GET /api/qbo/sync-health. No initialData: a healthy/
 *  dormant org is the common case and the card renders nothing for it, so
 *  there's no "$0.00 flash" risk this needs to guard against (contrast
 *  use-loads' KPI tiles). */
export function useQboSyncHealth() {
  return useQuery<QboSyncHealth>({
    queryKey: qboHealthKey,
    queryFn: () => requestJson<QboSyncHealth>("/api/qbo/sync-health"),
  });
}

// ---------------------------------------------------------------------------
// Mutations — invalidate qboHealthKey (C-4) then run the caller's onSuccess;
// toast the server message on error unless the caller overrides onError.
// Local copy of use-deductions.ts's useInvalidatingMutation (that factory is
// module-private there, not exported) — same shape, kept in sync by comment.
// ---------------------------------------------------------------------------

function useInvalidatingMutation<TVars, TData>(
  mutationFn: (vars: TVars) => Promise<TData>,
  options?: MutationExtras<TVars, TData>
) {
  const qc = useQueryClient();
  const { onSuccess, onError, ...rest } = options ?? {};
  return useMutation<TData, Error, TVars>({
    mutationFn,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: qboHealthKey });
      onSuccess?.(...args);
    },
    onError: onError ?? ((e) => toast.error(e.message)),
    ...rest,
  });
}

/** useQboRetry — POST /api/qbo/retry { entity, id }. Requeues a failed/
 *  dead-lettered push (resets its attempt counter server-side). */
export function useQboRetry(options?: MutationExtras<QboRetryInput, { success: boolean }>) {
  return useInvalidatingMutation<QboRetryInput, { success: boolean }>(
    (data) =>
      requestJson<{ success: boolean }>("/api/qbo/retry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
    options
  );
}

/** useQboResetRefs — POST /api/qbo/reset-refs (no body). Clears cached QBO
 *  item/account/class ref pointers, forcing re-resolution on the next push. */
export function useQboResetRefs(options?: MutationExtras<void, { cleared: number }>) {
  return useInvalidatingMutation<void, { cleared: number }>(
    () =>
      requestJson<{ cleared: number }>("/api/qbo/reset-refs", {
        method: "POST",
      }),
    options
  );
}
