"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { MAX_ALERT_WINDOW_DAYS } from "@/lib/compliance-shared";
import { useExpiringDocuments } from "@/lib/hooks/use-compliance";
import { navBadgesKey } from "@/lib/hooks/load-keys";
import { requestJson } from "@/lib/hooks/request-json";
import { inboxCountKey } from "@/lib/hooks/use-inbox-actions";
import { useOperationsUnreadTotal } from "@/lib/hooks/use-operations-inbox";
import {
  canonicalInboxFilters,
  inboxListSearchParams,
  type InboxListEnvelope,
} from "@/lib/inbox/list-types";
import { canAccessRoute } from "@/lib/nav-access";

/**
 * THE `/decisions` BADGE (R11; renamed from `/inbox` — the old decision
 * queue moved off `/inbox` so the URL could become the driver-message
 * surface, owner ruling 2026-09-10). `/inbox` now carries its OWN, separate
 * badge below (`useOperationsUnreadTotal`) — the two counts are unrelated
 * queues and must never share a `NavBadges` key.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHAT THIS REPLACED, AND WHY THE REPLACEMENT IS SIMPLER
 * ────────────────────────────────────────────────────────────────────────────
 * The old badge carried a three-way fallback: the Needs-Attention count route
 * when the capability was on, the LEGACY all-agents `Proposed` array length when
 * the route 404'd, and a forced `0` when the route existed but errored — plus a
 * per-agent hover breakdown that described the composition of whichever of those
 * two numbers happened to be rendered. All of that machinery existed because two
 * queues were live at once and neither could be trusted to be the whole truth.
 *
 * After the flip there is ONE queue, so there is one number.
 *
 * THE ONE RULE THAT SURVIVES, because it was never about the fallback: **the
 * badge never derives from a fetched array length.** It reads `totalCount` off
 * the list envelope — the server's count over the SAME filters as the page (C-1:
 * a total computed under a different predicate than the page is a lie about the
 * page). A `.length` here would silently cap at the page size and quietly
 * under-report a backlog, which is the exact failure the old plan's §10.2 named.
 *
 * AND THE OTHER: an ERROR is not a zero. `useQuery` leaves `data` undefined on
 * failure, and the badge renders `0` — the same "nothing to show" convention
 * every other badge uses — rather than the last successful number under a badge
 * that looks live. An operator sees no promise instead of a wrong one.
 */

/** The default (unfiltered) open view — the same canonical filter object the
 *  `/decisions` page's first render uses, so the badge and the page agree on
 *  what "open" means instead of each deciding separately. */
const OPEN_FILTERS = canonicalInboxFilters({});

export function buildNavBadgeRecord({
  unassigned,
  overdue,
  inboxOpen,
  compliance,
  operationsUnread,
}: {
  unassigned: number;
  overdue: number;
  /** The server's `totalCount` for the open decision queue. Never an array length. */
  inboxOpen: number;
  compliance: number;
  /** The server's `unreadTotal` for driver messages. Never an array length. */
  operationsUnread: number;
}): Record<string, number> {
  return {
    "/dispatch": unassigned,
    "/billing": overdue,
    "/decisions": inboxOpen,
    "/compliance": compliance,
    "/inbox": operationsUnread,
  };
}

const STATIC_BADGE_TITLES: Record<string, string> = {
  "/billing": "Invoices 31+ days past due",
  // §0.5/R-4: per-category lead days (CDL 60, Immigration 90, ...), not a
  // flat 30 — the tooltip must not promise a rule the query does not run
  // (C-52). scope="due" below is what makes this honest.
  "/compliance": "Expired or due for renewal",
  "/decisions": "Items waiting on a person",
  "/inbox": "Unread driver messages",
};

export interface NavBadges {
  counts: Record<string, number>;
  titles: Record<string, string | undefined>;
}

/**
 * Gate for the `/inbox` unread badge query (review finding, 2026-09-10 — the
 * badge 403 loop). A role without `/inbox` access (accountant, driver,
 * readonly) has its GET `/api/operations/inbox/unread` refused server-side;
 * an unconditional query on a 60s interval turned every refusal into the
 * NEXT one, forever, on every page (`useNavBadges` runs in the always-mounted
 * app shell). Mirrors the same grant `nav-access.ts` already uses to decide
 * whether to DRAW the `/inbox` link — C-2: this only controls whether the
 * badge query fires, never a substitute for the server's own 403.
 */
export function operationsUnreadBadgeEnabled(role: string | undefined): boolean {
  return canAccessRoute(role, "/inbox");
}

/**
 * The badge's own read. It is a SEPARATE query from `useInboxList`'s infinite
 * query on purpose: the badge renders on every page, and subscribing the app
 * shell to the list's paginated cache would make an unrelated screen re-render
 * on every page the operator scrolls in the inbox. `inboxCountKey` is the key
 * every action's C-4 invalidation table already names, so a decision refreshes
 * this the moment it commits.
 */
function useInboxOpenCount() {
  return useQuery<InboxListEnvelope>({
    queryKey: inboxCountKey,
    queryFn: () =>
      requestJson<InboxListEnvelope>(`/api/inbox/items?${inboxListSearchParams(OPEN_FILTERS, null)}`),
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
}

export interface NavBadgeCounts {
  unassigned: number;
  overdue: number;
}

export function useNavBadgeCounts() {
  return useQuery<NavBadgeCounts>({
    queryKey: navBadgesKey,
    queryFn: () => requestJson<NavBadgeCounts>("/api/nav/badges"),
    staleTime: 60_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
}

/**
 * Shared nav badge aggregation, extracted to keep the pinned app shell lean.
 * `role` is the signed-in user's role (app-shell already resolves it via
 * `useMe()`) — passed through solely to gate the `/inbox` badge query for a
 * role that cannot access it; the OTHER badges are unaffected and unchanged.
 */
export function useNavBadges(role?: string): NavBadges {
  const { data: badges } = useNavBadgeCounts();
  // §0.5: scope="due" resolves per-category lead days server-side (C-2) —
  // `days` is ignored by the server for this scope; MAX_ALERT_WINDOW_DAYS is
  // sent only because the query schema requires a valid value.
  const { data: compliance } = useExpiringDocuments(MAX_ALERT_WINDOW_DAYS, false, "due");
  const { data: inbox } = useInboxOpenCount();
  // The `/inbox` (driver-message) badge — a SEPARATE query from the
  // decisions-queue one above; see `useOperationsUnreadTotal`'s own file
  // header for why it stays cheap (this hook renders on every page). Gated
  // by role so a driver/accountant/readonly session never polls an endpoint
  // it is refused — see `operationsUnreadBadgeEnabled`'s header.
  const { data: operations } = useOperationsUnreadTotal({
    enabled: operationsUnreadBadgeEnabled(role),
  });

  return useMemo(() => {
    return {
      counts: buildNavBadgeRecord({
        unassigned: badges?.unassigned ?? 0,
        overdue: badges?.overdue ?? 0,
        // `?? 0` is the ERROR/loading case, not a coerced money value — see the
        // header: no badge beats a stale one.
        inboxOpen: inbox?.totalCount ?? 0,
        compliance: compliance?.rows.length ?? 0,
        operationsUnread: operations?.unreadTotal ?? 0,
      }),
      titles: STATIC_BADGE_TITLES,
    };
  }, [badges, compliance, inbox, operations]);
}
