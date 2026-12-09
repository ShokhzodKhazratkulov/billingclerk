/**
 * WHO MAY SEE THE INBOX — one list, read by all three places that ask.
 *
 * ZERO SERVER IMPORTS (C-8): `@/lib/role-types` is a pure type module, so this
 * constant is safe inside the `"use client"` app shell that filters the sidebar.
 *
 * THE THREE READERS, and why they must not each keep their own copy:
 *   1. `src/lib/nav-access.ts` — decides whether the sidebar DRAWS the entry;
 *   2. `src/app/api/inbox/items/route.ts` — decides whether the data loads;
 *   3. `src/app/inbox/page.tsx` — decides whether the page renders at all.
 *
 * A shipped-and-caught bug (2026-08-18 panel finding): the nav entry was added
 * without a `NAV_ROUTE_GRANTS` entry. `canAccessRoute` treats an ungranted route
 * as "everyone may see it", so `driver` and `readonly` were shown an Inbox link
 * whose API answers 403 — a dead end drawn by the client for roles the server
 * refuses (DEFECT_LOG C-2's mirror image: the UI offering what the server
 * denies). The page was worse: it ran a database query and rendered a health
 * banner for exactly those roles before any of their fetches failed.
 *
 * `owner` IS LISTED even though `requireRole` short-circuits owner before it
 * consults the array (`src/lib/require-role.ts`). This constant is not only a
 * `requireRole` argument — `canAccessRoute` does a plain `includes`, so an
 * omitted `owner` would HIDE the inbox from the org's owner. The list is
 * therefore the complete answer to "who may view this", and the redundancy on
 * the `requireRole` side is the harmless half.
 *
 * Mirrors the surface this one replaces: `/agents`'s grant and
 * `ATTENTION_VIEW_ROLES`. Turning the new inbox on never widens read access
 * relative to the queue it takes over from.
 */
import type { Role } from "@/lib/role-types";

export const INBOX_VIEW_ROLES = [
  "owner",
  "admin",
  "dispatcher",
  "accountant",
] as const satisfies readonly Role[];

/** A mutable copy for `requireRole`, whose parameter is `Role[]`. */
export function inboxViewRoles(): Role[] {
  return [...INBOX_VIEW_ROLES];
}
