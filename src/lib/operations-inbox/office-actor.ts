import "server-only";

import type { MobileContext } from "@/lib/mobile/context";
import type { OrgSession } from "@/lib/require-auth";
import type { Role } from "@/lib/role-types";
import { OPERATIONS_INBOX_VIEW_ROLES } from "./contract";

/**
 * Lift a WEB session into the actor shape the operations-messaging server
 * already speaks.
 *
 * `sendOperationsMessage`/`listOperationsInbox` were written for the native app
 * and take a `MobileContext` — an `OrgSession` plus a `Role` and an explicit
 * `driverId`. An office user has NO driver identity, and that `null` is
 * load-bearing rather than cosmetic: it is what makes the message read as
 * office-authored (author row's `authorDriverId` stays null, the push title
 * becomes "Dispatch message", and the send path skips every
 * `isDriver`-restricted branch). Fabricating a driverId here would silently
 * turn a dispatcher into that driver.
 *
 * THROWS on a role that may not act here. The route has already gated with
 * `requireRole(operationsInboxViewRoles())`, so this is unreachable defence in
 * depth (C-6): both gates read the SAME constant, so they cannot drift, and the
 * only way to reach the throw is a caller that skipped the route gate entirely
 * — a programming error that must fail LOUD, never grant. It deliberately
 * throws rather than returning a nullable actor, because an ignored null is
 * precisely how a missing scope becomes a cross-tenant read.
 */
export function officeActorFromSession(session: OrgSession): MobileContext {
  if (!(OPERATIONS_INBOX_VIEW_ROLES as readonly string[]).includes(session.role)) {
    throw new Error(
      `officeActorFromSession: role "${session.role}" may not act on the operations inbox ` +
        `(allowed: ${OPERATIONS_INBOX_VIEW_ROLES.join(", ")}). The route must gate with ` +
        `requireRole(operationsInboxViewRoles()) before calling this.`
    );
  }
  return { ...session, role: session.role as Role, driverId: null };
}
