"use client";

/**
 * TanStack Query data layer for loads + drivers.
 *
 * Replaces the hand-rolled fetch + useState + manual-refetch logic that lived in
 * page.tsx (fetchLoads/fetchDrivers/setLoads + putLoad/saveLoad/handleDelete).
 *
 * Why this exists:
 * - `fetch` only REJECTS on a network error. An HTTP 4xx/5xx (RLS deny, Zod
 *   validation 400, duplicate 409, 404) is a RESOLVED response. The old handlers
 *   each had to remember to check `res.ok` or a rejected write would revert
 *   silently on the next refetch with no message (the load-table silent-failure
 *   class). Here that check is centralized in `requestJson` and turned into a
 *   thrown Error, so `onError` ALWAYS fires — the silent-failure class is dead.
 * - Every mutation invalidates ['loads'] on success, replacing the manual
 *   fetchLoads() call that followed every old handler.
 *
 * Money note (AGENTS.md): all money is integer CENTS on the wire. These hooks
 * pass financials straight through untouched — the API converts dollars→cents on
 * write and returns cents on read. Do NOT coerce/format money in this layer.
 */

import { useEffect, useRef } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import { requestJson } from "./request-json";
export type { LoadOrder, OrderVehicle } from "@/lib/p6/order-dto";

// Types split out of this file (LOC ratchet, docs/ENGINEERING_STANDARDS.md
// "Limits") — re-exported in full so every existing
// `import type { X } from "@/lib/hooks/use-loads"` keeps working unchanged.
export type {
  LoadStatus,
  InvoiceStatus,
  LoadFinancials,
  LoadCustomer,
  Load,
  Driver,
  Customer,
  FinancialsInput,
  CreateLoadInput,
  UpdateLoadInput,
  LoadUpdateResult,
} from "./load-types";
import type {
  Load,
  Driver,
  Customer,
  CreateLoadInput,
  UpdateLoadInput,
  LoadUpdateResult,
} from "./load-types";
import {
  canonicalLoadUpdateMerge,
  inverseLoadPatch,
  loadMutationQueue,
  loadMutationRevisions,
  optimisticLoadMerge,
} from "@/lib/load-cache-merge";
import { customersKey, driversKey, loadsKey, navBadgesKey } from "./load-keys";
import { invalidateOperationalAnalytics } from "./operational-analytics-keys";
import { collectionReviewKey } from "./use-collections";
import { invalidateTripCaches } from "./trip-keys";
import { customerCreditKeyRoot } from "./credit-limit-keys";
export { customersKey, driversKey, loadsKey, navBadgesKey } from "./load-keys";

// Load-documents hooks split out of this file (LOC ratchet) — re-exported in
// full so every existing `import { X } from "@/lib/hooks/use-loads"` keeps
// working unchanged.
export {
  loadDocumentsKey,
  loadDocumentDownloadHref,
  useLoadDocuments,
  useUploadLoadDocument,
} from "./use-load-documents";
export type { LoadDocument, UploadLoadDocumentInput } from "./use-load-documents";

// ---------------------------------------------------------------------------
// Query keys — one stable place so callers and invalidations never drift.
// ---------------------------------------------------------------------------

// The res.ok→throw fetch helper lives in ./request-json (shared with the
// driver mutation hooks); every query/mutation below routes through it.

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/**
 * useLoads — GET /api/loads -> Load[].
 *
 * `enabled` lets the caller gate the fetch behind an authed session (preserves
 * the old "fetch only after authClient.getSession() succeeds" ordering — pass
 * `enabled: !!session`). Defaults to true so it also works standalone.
 *
 * `initialData: []` keeps `data` a non-undefined array so the derived stats
 * (revenue/activeLoads/pendingCollections) and `.filter(...)` calls don't need
 * null-guards — matching the old `useState<any[]>([])` default.
 */
export function useLoads(options?: { enabled?: boolean }) {
  // No initialData: with seeded initialData the query status is `success`
  // immediately and isLoading is permanently false, so the table could never
  // show a loading state and would flash "Fleet Inventory Empty" during the
  // first fetch. Without it, isLoading is true until the first response; callers
  // default `data` to [] in the destructure so stats/.filter never see undefined.
  return useQuery<Load[]>({
    queryKey: loadsKey,
    queryFn: () => requestJson<Load[]>("/api/loads"),
    enabled: options?.enabled ?? true,
    staleTime: 2 * 60 * 1000,
  });
}

/**
 * useDrivers — GET /api/drivers -> Driver[].
 *
 * ⚠️ NO initialData. `initialData: []` looked harmless but, combined with the
 * global `staleTime: 30s` (providers.tsx), it made React Query treat the empty
 * array as FRESH for 30 seconds and SKIP the mount fetch entirely — so the
 * driver list (the "Assign Operator" select, the ingestion form dropdown) sat
 * empty for up to 30s before the first refetch populated it. Omitting
 * initialData makes the query fetch immediately on mount; callers already
 * default `data` to [] in the destructure (`const { data: drivers = [] }`), so
 * `.map`/`.find` never see undefined. (Same reasoning as useLoads above.)
 */
export function useDrivers(options?: { enabled?: boolean }) {
  return useQuery<Driver[]>({
    queryKey: driversKey,
    queryFn: () => requestJson<Driver[]>("/api/drivers"),
    enabled: options?.enabled ?? true,
  });
}

/**
 * useCustomers — GET /api/customers -> Customer[] (the broker directory).
 *
 * Same no-initialData reasoning as useDrivers (an `initialData: []` would read as
 * fresh for 30s and skip the mount fetch). Backs the +New-Load customer-name
 * autocomplete and the dispatch broker filter, so the 382 seeded brokers are
 * reachable even before any of them has an open load.
 */
export function useCustomers(options?: { enabled?: boolean }) {
  return useQuery<Customer[]>({
    queryKey: customersKey,
    queryFn: () => requestJson<Customer[]>("/api/customers"),
    enabled: options?.enabled ?? true,
  });
}

// ---------------------------------------------------------------------------
// Mutations
//
// Each accepts optional onSuccess/onError so a caller can layer behavior (e.g.
// close the sidebar after create, alert the message on error) WITHOUT losing the
// built-in cache invalidation / error surfacing. We pass `options` through to
// useMutation but always run our own invalidate first in onSuccess.
// ---------------------------------------------------------------------------

type MutationExtras<TVars, TData> = Omit<
  UseMutationOptions<TData, Error, TVars>,
  "mutationFn"
>;

/**
 * useCreateLoad — POST /api/loads (full body). Replaces saveLoad(); the caller
 * wires onSuccess to close the sidebar and onError to alert(error.message).
 *
 * On success invalidates ['loads'] AND ['customers']: the route upserts a
 * Customer for the broker name (resolveCustomerId), so a load for a brand-new
 * broker must refresh the directory or the +New-Load autocomplete / dispatch
 * broker filter won't know the broker until a full reload.
 */
export function useCreateLoad(options?: MutationExtras<CreateLoadInput, Load>) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<Load, Error, CreateLoadInput>({
    mutationFn: (data) =>
      requestJson<Load>("/api/loads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
    onSuccess: async (...args) => {
      qc.invalidateQueries({ queryKey: loadsKey });
      qc.invalidateQueries({ queryKey: collectionReviewKey });
      qc.invalidateQueries({ queryKey: navBadgesKey });
      qc.invalidateQueries({ queryKey: customersKey });
      qc.invalidateQueries({ queryKey: customerCreditKeyRoot });
      // First load / first broker ticks the onboarding checklist. Literal key
      // (not the imported onboardingKey const) to avoid a use-loads↔use-onboarding
      // import cycle — use-onboarding already imports driversKey from here.
      qc.invalidateQueries({ queryKey: ["onboarding"] });
      await invalidateOperationalAnalytics(qc);
      onSuccess?.(...args);
    },
    ...rest,
  });
}

// ---------------------------------------------------------------------------
// Optimistic-update helpers for useUpdateLoad.
//
// SAFE fields are the ones we (a) write into the cache immediately on mutate and
// (b) capture for the Undo action. Money amounts (grossRate/driverPay) are
// deliberately EXCLUDED from both: they are DOLLARS on the wire but CENTS in the
// cache (AGENTS.md), so merging a write payload into the cache would corrupt the
// display by 100x until the refetch. Money edits stay non-optimistic + no Undo.
//
// Date-day fields are SAFE for display, but cached GET values are ISO timestamps
// while PUT intentionally accepts strict YYYY-MM-DD only. Undo normalizes the
// cached value back to a day string before replaying it.
// ---------------------------------------------------------------------------

/** The cached load with the patch's display-safe fields applied. */
function optimisticMerge(l: Load, patch: UpdateLoadInput): Load {
  return optimisticLoadMerge(l, patch);
}

/**
 * useUpdateLoad — PUT /api/loads with a partial { id, ...patch } body. This is
 * the single shared mutation behind the five old handlers (status / invoice /
 * due-date / notes / driver). On success invalidates ['loads'].
 *
 * Optimistic + undoable (P-TIER1.3): display-safe fields are written into the
 * ['loads'] cache immediately (rolled back on error), and a successful save
 * shows a "Saved — Undo" toast whose action replays the inverse patch. Both
 * behaviors live HERE so every call site (billing row edits, dispatch inline
 * edits, the load drawer) gets them without wiring.
 *
 * Thin typed wrappers for the call sites (so callers don't hand-build bodies):
 *   const update = useUpdateLoad();
 *   update.mutate({ id, status: "Delivered" });
 *   update.mutate({ id, financials: { invoiceStatus: "Sent" } });
 *   update.mutate({ id, financials: { dueDate } });
 *   update.mutate({ id, additionalNotes: notes });
 *   update.mutate({ id, driverId });
 */
export function useUpdateLoad(
  // onMutate is excluded at the type level: this hook owns the optimistic
  // context and a caller-supplied onMutate would clobber it.
  options?: Omit<MutationExtras<UpdateLoadInput, LoadUpdateResult>, "onMutate">
) {
  const qc = useQueryClient();
  const { onSuccess, onError, ...rest } = options ?? {};
  // Runtime backstop for an untyped caller sneaking onMutate through the Omit.
  delete (rest as { onMutate?: unknown }).onMutate;
  // The Undo action needs to call THIS mutation's mutate from inside its own
  // onSuccess — a ref breaks that create-time circularity.
  const mutateRef = useRef<(vars: UpdateLoadInput) => void>(() => {});
  const mutation = useMutation<
    LoadUpdateResult,
    Error,
    UpdateLoadInput,
    { before?: Load; revision: number }
  >({
    mutationFn: (vars) => {
      // Strip the internal Undo marker — it must never go on the wire.
      const body = { ...vars };
      delete body.__undo;
      return loadMutationQueue.run(vars.id, () =>
        requestJson<Load>("/api/loads", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      );
    },
    onMutate: async (vars) => {
      // Issue before the first await so "newer" reflects the operator's action
      // order, not whichever cancelQueries promise happens to settle first.
      const revision = loadMutationRevisions.issue(vars.id);
      // Snapshot ONLY the mutated row (not the whole list) for rollback, then
      // apply the display-safe fields immediately. Scoping the snapshot to the
      // single row means a concurrent optimistic write on a SIBLING row (e.g.
      // dragging card B while card A's mutation is still in flight) survives
      // this mutation's onError — restoring a whole-list snapshot here would
      // silently clobber B's independent write with a pre-B state.
      await qc.cancelQueries({ queryKey: loadsKey });
      const prev = qc.getQueryData<Load[]>(loadsKey);
      const before = prev?.find((l) => l.id === vars.id);
      if (prev && before) {
        qc.setQueryData<Load[]>(
          loadsKey,
          prev.map((l) => (l.id === vars.id ? optimisticMerge(l, vars) : l))
        );
      }
      return { before, revision };
    },
    onError: (e, vars, ctx, mctx) => {
      const isLatest = !ctx || loadMutationRevisions.isLatest(vars.id, ctx.revision);
      // Restore only THIS row's pre-mutation state — every other row (incl. a
      // sibling's independent optimistic write made after this one started) is
      // left untouched.
      if (ctx?.before && isLatest) {
        qc.setQueryData<Load[]>(loadsKey, (cur) =>
          cur?.map((l) => (l.id === vars.id ? (ctx.before as Load) : l))
        );
      }
      if (ctx) loadMutationRevisions.finish(vars.id, ctx.revision);
      qc.invalidateQueries({ queryKey: collectionReviewKey });
      qc.invalidateQueries({ queryKey: customerCreditKeyRoot });
      if (!isLatest) return;
      // A stale failure intentionally skips rollback so it cannot erase a newer
      // optimistic edit. Refetch is the final authority if every overlapping
      // mutation failed or a server-side side effect changed another field.
      qc.invalidateQueries({ queryKey: loadsKey });
      qc.invalidateQueries({ queryKey: collectionReviewKey });
      onError?.(e, vars, ctx, mctx);
    },
    onSuccess: async (data, vars, ctx, mctx) => {
      const isLatest = !ctx || loadMutationRevisions.isLatest(vars.id, ctx.revision);
      if (ctx && isLatest) {
        qc.setQueryData<Load[]>(loadsKey, (current) =>
          current?.map((load) =>
            load.id === vars.id ? canonicalLoadUpdateMerge(load, data) : load
          )
        );
      }
      if (ctx) loadMutationRevisions.finish(vars.id, ctx.revision);
      qc.invalidateQueries({ queryKey: collectionReviewKey });
      qc.invalidateQueries({ queryKey: customerCreditKeyRoot });
      if (!isLatest) return;
      qc.invalidateQueries({ queryKey: ["audit", "load", vars.id] });
      qc.invalidateQueries({ queryKey: navBadgesKey });
      // The legacy aggregate sync can revise this Load's canonical
      // LoadCompensation even when the Trip.version does not move. Refresh the
      // Trip detail fingerprint first; paid old-key queries are cancelled and
      // marked stale without refetching by invalidateTripCaches.
      await invalidateTripCaches(qc);
      if (vars.__undo) {
        toast.success("Change undone");
      } else if (ctx?.before) {
        const inv = inverseLoadPatch(ctx.before, vars);
        if (inv) {
          toast.success("Saved", {
            action: { label: "Undo", onClick: () => mutateRef.current(inv) },
          });
        }
      }
      onSuccess?.(data, vars, ctx, mctx);
    },
    ...rest,
  });
  // Refresh the ref AFTER render (React Compiler forbids ref writes during
  // render). The Undo toast's onClick only fires post-commit, so the effect has
  // always run by the time the ref is read.
  useEffect(() => {
    mutateRef.current = mutation.mutate;
  });
  return mutation;
}

/**
 * useDeleteLoad — DELETE /api/loads?id=<id> (query-string, NOT a JSON body).
 * Takes just the id string. On success invalidates ['loads'].
 *
 * NOTE: the confirm() guard from the old handleDelete must stay at the CALL SITE
 * (before calling .mutate), not in here — a hook shouldn't pop a browser dialog.
 */
export function useDeleteLoad(
  options?: MutationExtras<string, { success: boolean }>
) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<{ success: boolean }, Error, string>({
    mutationFn: (id) =>
      requestJson<{ success: boolean }>(
        `/api/loads?id=${encodeURIComponent(id)}`,
        { method: "DELETE" }
      ),
    onSuccess: async (...args) => {
      qc.invalidateQueries({ queryKey: loadsKey });
      qc.invalidateQueries({ queryKey: collectionReviewKey });
      qc.invalidateQueries({ queryKey: navBadgesKey });
      qc.invalidateQueries({ queryKey: customerCreditKeyRoot });
      await invalidateOperationalAnalytics(qc);
      onSuccess?.(...args);
    },
    ...rest,
  });
}
