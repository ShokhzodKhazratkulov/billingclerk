"use client";

/**
 * Client data layer for `/decisions`.
 *
 * C-8: every import here is either a browser-safe library
 * (`@tanstack/react-query`), this repo's fetch helper, or the ZERO-server-import
 * contract module `@/lib/inbox/list-types`. Nothing here reaches
 * `@/lib/inbox/read`, `cursor`, `with-org`, `db` or `pg` — those are the imports
 * that turn a `"use client"` tree into a "Can't resolve 'dns'" build failure
 * that `tsc` and `vitest` both pass.
 *
 * C-4: this hook IS the cache. No component copies its pages into `useState`;
 * every count, dollar and row is read from the query cache on each render. There
 * are no mutations in this release, so there is nothing to invalidate — when the
 * executor lands (R6) its `useMutation` invalidates `inboxKey` and every page
 * under it refetches.
 */
import { useInfiniteQuery, keepPreviousData } from "@tanstack/react-query";
import { requestJson } from "@/lib/hooks/request-json";
import {
  inboxListSearchParams,
  type CanonicalInboxFilters,
  type InboxListEnvelope,
} from "@/lib/inbox/list-types";

/** The root every inbox key hangs off — the blunt instrument a later decision
 *  mutation invalidates. */
export const inboxKey = ["inbox"] as const;

export const inboxListKey = (filters: CanonicalInboxFilters) =>
  [...inboxKey, "list", filters] as const;

/** Poll only while the tab is visible — a background tab must not keep a queue
 *  hot (the needs-attention §13 rule, carried). */
export const INBOX_POLL_MS = 15_000;
export const INBOX_STALE_MS = 30_000;

export function inboxListPageUrl(
  filters: CanonicalInboxFilters,
  cursor: string | null
): string {
  return `/api/inbox/items?${inboxListSearchParams(filters, cursor)}`;
}

export function useInboxList(filters: CanonicalInboxFilters, enabled = true) {
  return useInfiniteQuery<InboxListEnvelope>({
    queryKey: inboxListKey(filters),
    queryFn: ({ pageParam }) =>
      requestJson<InboxListEnvelope>(inboxListPageUrl(filters, pageParam as string | null)),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled,
    refetchInterval: INBOX_POLL_MS,
    refetchIntervalInBackground: false,
    staleTime: INBOX_STALE_MS,
    // Keep the previous filter's rows on screen while the new ones load, so a
    // chip click does not blank the list.
    placeholderData: keepPreviousData,
  });
}
