import type { Role } from "@/lib/require-role";
import { GMAIL_VIEW_ROLES } from "@/lib/gmail/types";
import { INBOX_VIEW_ROLES } from "@/lib/inbox/access";
import { OPERATIONS_INBOX_VIEW_ROLES } from "@/lib/operations-inbox/contract";
import { canAccessOffice } from "@/lib/office-access";

/**
 * Client-side mirrors of coarse server GET grants for top-level navigation.
 * Omitting a route means every eligible office role can view it. This only
 * controls visibility; each API remains the authorization boundary.
 */
export const NAV_ROUTE_GRANTS: Readonly<
  Record<string, readonly Role[]>
> = {
  "/reports": ["owner", "admin", "accountant"],
  "/settlements": ["owner", "admin", "dispatcher", "accountant"],
  // R11 REMOVED the `/agents` grant with the surface. The URL now 308s to
  // `/decisions` at the edge (`next.config.ts`), so it never reaches a page that
  // could consult this map, and `/decisions`'s own grant below is the one that
  // decides. Leaving a grant for a dead route is a permission nobody can
  // enumerate the effect of.
  // Not a hand-copy of the line above: `INBOX_VIEW_ROLES` is the SAME constant
  // `/api/inbox/items` and `/app/decisions/page.tsx` gate on, so the sidebar cannot
  // drift into offering a link the server refuses. Omitting a route here means
  // "everyone may see it" (see `canAccessRoute` below) — which is exactly how
  // `driver` and `readonly` were shown a Decisions entry that dead-ended in 403s.
  //
  // 2026-09-10: this surface (and grant) moved from `/inbox` to `/decisions`;
  // `/inbox` is deliberately NOT a key here — a sibling slice grants it to
  // driver↔dispatch messages.
  "/decisions": INBOX_VIEW_ROLES,
  // `/inbox` is now the driver<->dispatch MESSAGE surface (owner ruling
  // 2026-09-10; the OLD decision queue that used to answer this URL is
  // moving to `/decisions` on a sibling branch). Not a hand-copy of a
  // separate list: `OPERATIONS_INBOX_VIEW_ROLES` is the SAME constant
  // `/api/operations/inbox*` and `/app/inbox/page.tsx` gate on, so the
  // sidebar cannot drift into offering a link the server refuses. Omitting a
  // route here means "everyone may see it" (see `canAccessRoute` below) —
  // which is exactly how `driver` and `readonly` were once shown an Inbox
  // entry that dead-ended in 403s.
  "/inbox": OPERATIONS_INBOX_VIEW_ROLES,
  "/emails": GMAIL_VIEW_ROLES,
  // Trip workspace reads use this exact office-role grant server-side. Native
  // driver-own Trip reads remain deferred behind the measured mobile gate.
  "/trips": ["owner", "admin", "dispatcher", "accountant"],
  // R12: /decisions/evidence's routes (GET /api/recon-agent/evidence|backlog|intake-stats|noise)
  // are all requireRole(["admin"]) or (["owner","admin"]) server-side (C-2: this entry only
  // controls the nav LINK's visibility — the real enforcement already lives in each route).
  "/decisions/evidence": ["owner", "admin"],
  // SAF-4a: mirrors GET /api/claims's requireRole (driver excluded, C-40).
  // C-2: visibility only — every claim route re-checks server-side.
  "/claims": ["owner", "admin", "dispatcher", "accountant", "readonly"],
  // SAF-5: mirrors requireRole on every roadside GET; omitting a route here
  // means every member — a `driver` web session — sees the link and dead-ends
  // in 403s (the `/decisions` C-61 instance this file records above). NOTE
  // (pre-existing, NOT fixed here): `/compliance` is omitted from this map
  // today too.
  "/safety/roadside": ["owner", "admin", "dispatcher", "accountant", "readonly"], // wave-b/tree2
  // FLT-9: mirrors FLEET_READ_ROLES on every /api/fleet/units|summary|[kind]/[id]
  // GET (src/lib/fleet/route-support.ts); driver excluded. C-2: visibility only.
  "/fleet": ["owner", "admin", "dispatcher", "accountant", "readonly"],
  // FLT-5: same grant as /fleet — GET /api/fleet/economics is FLEET_READ_ROLES.
  "/fleet/performance": ["owner", "admin", "dispatcher", "accountant", "readonly"],
  // SAF-6: mirrors the accident-register GET routes; driver excluded.
  "/safety/accidents": ["owner", "admin", "dispatcher", "accountant", "readonly"], // wave-b/tree3
  // SAF-7: medical-adjacent PII — mirrors DA_ROLES (admin; owner bypasses) on every
  // /api/safety/drug-alcohol route. C-2: visibility only.
  "/safety/drug-alcohol": ["owner", "admin"], // wave-d/saf-7
  // SAF-3: mirrors INSURANCE_READ_ROLES (driver excluded). C-2: visibility only.
  "/safety/insurance": ["owner", "admin", "dispatcher", "accountant", "readonly"], // wave-d/saf-3
};

export function canAccessRoute(
  role: string | undefined,
  href: string
): boolean {
  if (!canAccessOffice(role)) return false;
  const allowed = NAV_ROUTE_GRANTS[href];
  if (!allowed) return true;
  if (!role) return false;
  return allowed.includes(role as Role);
}
