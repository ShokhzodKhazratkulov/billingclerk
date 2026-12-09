"use client";

/**
 * Client data layer for the driver-message `/inbox` (owner ruling 2026-09-10:
 * office reads/answers driver<->dispatch messages here; the OLD decision
 * queue that used to live at this URL is moving to `/decisions` in a sibling
 * slice).
 *
 * C-8: every import here is a browser-safe library (`@tanstack/react-query`),
 * this repo's fetch helper (`request-json`), or the ZERO-server-import
 * STAND-IN contract module `@/lib/operations-inbox/contract`. Nothing here
 * reaches a server module — this file must keep type-checking once slice B's
 * real contract/routes land.
 *
 * C-4: the query cache is the ONLY state for conversations/messages here — no
 * component copies a list or thread into `useState`. Every mutation
 * invalidates every affected key through `operationsInboxInvalidationTable`
 * below, which is the SINGLE source of truth both the mutations' `onSuccess`
 * handlers and this file's own test consult, so a key can't be added to one
 * and forgotten in the other (see docs/DEFECT_LOG.md C-4).
 */
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { requestJson } from "./request-json";
import {
  operationsInboxSendSchema,
  type OperationsInboxListEnvelope,
  type OperationsInboxSendInput,
  type OperationsInboxSendResult,
  type OperationsInboxThreadEnvelope,
  type OperationsInboxUnreadEnvelope,
} from "@/lib/operations-inbox/contract";

export const operationsInboxKey = ["operations-inbox"] as const;
export const operationsInboxListKey = () => [...operationsInboxKey, "list"] as const;
export const operationsInboxThreadKey = (conversationId: string) =>
  [...operationsInboxKey, "thread", conversationId] as const;
export const operationsInboxUnreadKey = [...operationsInboxKey, "unread"] as const;

// Poll only while the tab is visible (refetchIntervalInBackground: false) —
// a background tab must not keep this hot, mirroring the house rule already
// documented on the decision-queue's `use-inbox.ts`.
const LIST_POLL_MS = 15_000;
const LIST_STALE_MS = 30_000;
// The unread count feeds the nav badge on EVERY page (use-nav-badges.ts), so
// it stays cheap: a longer interval than the list/thread polls.
const UNREAD_POLL_MS = 60_000;
const UNREAD_STALE_MS = 60_000;

export function useOperationsInboxList() {
  return useQuery<OperationsInboxListEnvelope>({
    queryKey: operationsInboxListKey(),
    queryFn: () => requestJson<OperationsInboxListEnvelope>("/api/operations/inbox"),
    refetchInterval: LIST_POLL_MS,
    refetchIntervalInBackground: false,
    staleTime: LIST_STALE_MS,
  });
}

export function useOperationsThread(conversationId: string | null) {
  return useQuery<OperationsInboxThreadEnvelope>({
    queryKey: operationsInboxThreadKey(conversationId ?? ""),
    queryFn: () =>
      requestJson<OperationsInboxThreadEnvelope>(
        `/api/operations/inbox/${encodeURIComponent(conversationId ?? "")}`
      ),
    enabled: Boolean(conversationId),
    refetchInterval: LIST_POLL_MS,
    refetchIntervalInBackground: false,
    staleTime: LIST_STALE_MS,
  });
}

/**
 * `options.enabled` lets a caller (the nav badge) gate this off entirely for
 * a role that cannot see `/inbox` — the endpoint 403s for those roles, and
 * an unconditional query on a 60s interval turned that into a PERPETUAL
 * refused-request loop, forever, on every page, for every accountant/
 * driver/readonly session (review finding, 2026-09-10). Defaults to `true`
 * (unchanged behavior) so existing callers are unaffected.
 */
export function useOperationsUnreadTotal(options?: { enabled?: boolean }) {
  return useQuery<OperationsInboxUnreadEnvelope>({
    queryKey: operationsInboxUnreadKey,
    queryFn: () => requestJson<OperationsInboxUnreadEnvelope>("/api/operations/inbox/unread"),
    staleTime: UNREAD_STALE_MS,
    refetchInterval: UNREAD_POLL_MS,
    refetchIntervalInBackground: false,
    enabled: options?.enabled ?? true,
  });
}

type InvalidationGroup = "list" | "thread" | "unread";

/**
 * C-4: which query-key GROUPS each operations-inbox mutation invalidates.
 * `invalidateGroups` below reads this table to perform the actual
 * invalidation (it is not just documentation an author can forget to keep in
 * sync) — a test asserting these arrays is therefore also a test of what
 * really gets invalidated at runtime.
 */
export const operationsInboxInvalidationTable: Record<
  "sendMessage" | "markRead",
  readonly InvalidationGroup[]
> = {
  sendMessage: ["list", "thread", "unread"],
  // "thread" added 2026-09-10 (review finding): without it, the thread's
  // OWN cached `unreadCount` did not refresh to 0 until its own 15s poll
  // caught up, widening the window in which a same-valued later burst could
  // collide with the read-through dedupe key (readThroughKey now also fixes
  // that key itself, independent of this timing — see model.ts).
  markRead: ["list", "thread", "unread"],
};

function invalidateGroups(
  queryClient: QueryClient,
  groups: readonly InvalidationGroup[],
  threadId: string | null
): Promise<unknown>[] {
  const jobs: Promise<unknown>[] = [];
  if (groups.includes("list")) {
    jobs.push(queryClient.invalidateQueries({ queryKey: operationsInboxListKey() }));
  }
  if (groups.includes("unread")) {
    jobs.push(queryClient.invalidateQueries({ queryKey: operationsInboxUnreadKey }));
  }
  if (groups.includes("thread") && threadId) {
    jobs.push(queryClient.invalidateQueries({ queryKey: operationsInboxThreadKey(threadId) }));
  }
  return jobs;
}

/**
 * Sends a message — either into an existing thread (`conversationId`) or
 * starting a new one (`driverId`, optionally `loadId`). Reused by both the
 * reply composer and the new-message dialog since both hit the same pinned
 * `POST /api/operations/inbox` endpoint.
 */
export function useSendOperationsMessage() {
  const queryClient = useQueryClient();
  return useMutation<OperationsInboxSendResult, Error, OperationsInboxSendInput>({
    mutationFn: (input) => {
      // Validate client-side against the exact pinned schema before the
      // network call — a 400 for a malformed payload should never need a
      // round trip to discover.
      const parsed = operationsInboxSendSchema.parse(input);
      return requestJson<OperationsInboxSendResult>("/api/operations/inbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed),
      });
    },
    onSuccess: async (result) => {
      await Promise.all(
        invalidateGroups(queryClient, operationsInboxInvalidationTable.sendMessage, result.conversationId)
      );
    },
  });
}

/** Marks a thread read for the caller. Sending into a thread already marks
 *  it read server-side (per the pinned contract); this hook is the
 *  read-through path used when a driver's earlier unread messages are simply
 *  being viewed with no reply. */
export function useMarkOperationsRead() {
  const queryClient = useQueryClient();
  return useMutation<{ ok: true }, Error, { conversationId: string }>({
    mutationFn: ({ conversationId }) =>
      requestJson<{ ok: true }>(`/api/operations/inbox/${encodeURIComponent(conversationId)}/read`, {
        method: "POST",
      }),
    onSuccess: async (_result, variables) => {
      await Promise.all(
        invalidateGroups(queryClient, operationsInboxInvalidationTable.markRead, variables.conversationId)
      );
    },
  });
}
