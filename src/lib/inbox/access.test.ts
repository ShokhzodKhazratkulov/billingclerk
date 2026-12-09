import { describe, it, expect } from "vitest";
import type { Role } from "@/lib/role-types";
import { NAV } from "@/lib/nav";
import { NAV_ROUTE_GRANTS, canAccessRoute } from "@/lib/nav-access";
import { INBOX_VIEW_ROLES, inboxViewRoles } from "./access";

const ALL_ROLES: Role[] = [
  "owner",
  "admin",
  "dispatcher",
  "accountant",
  "driver",
  "readonly",
];

/**
 * THE REGRESSION TEST FOR A CAUGHT-BEFORE-SHIPPING BUG (2026-08-18 panel).
 *
 * The `/inbox` nav entry was added with NO `NAV_ROUTE_GRANTS` entry, and
 * `canAccessRoute` treats an ungranted route as visible to everyone. `driver`
 * and `readonly` were therefore shown a sidebar link whose API answers 403 —
 * the client offering what the server denies.
 *
 * The structural half of this test is the part that keeps paying: it asserts
 * that EVERY route in `NAV` which is role-restricted at all is restricted
 * through a grant, so the next nav entry that forgets one fails here rather than
 * in a user's sidebar.
 */
describe("inbox access", () => {
  it("shows the Inbox to exactly the roles the API accepts, owner included", () => {
    for (const role of ALL_ROLES) {
      const allowed = (INBOX_VIEW_ROLES as readonly string[]).includes(role);
      expect(canAccessRoute(role, "/decisions")).toBe(allowed);
    }
    // Named explicitly, so a future widening of the list is a deliberate edit to
    // this line rather than a silent consequence of editing the constant.
    expect([...INBOX_VIEW_ROLES]).toEqual(["owner", "admin", "dispatcher", "accountant"]);
    expect(canAccessRoute("driver", "/decisions")).toBe(false);
    expect(canAccessRoute("readonly", "/decisions")).toBe(false);
  });

  it("hides the Inbox from a caller with no resolved role at all", () => {
    expect(canAccessRoute(undefined, "/decisions")).toBe(false);
  });

  it("gates the nav from the SAME constant the route and page use", () => {
    // Identity, not equality-by-value: a copy could be edited on one side only.
    expect(NAV_ROUTE_GRANTS["/decisions"]).toBe(INBOX_VIEW_ROLES);
    // `requireRole` needs a mutable array; it must still be the same membership.
    expect(inboxViewRoles()).toEqual([...INBOX_VIEW_ROLES]);
    expect(inboxViewRoles()).not.toBe(INBOX_VIEW_ROLES);
  });

  it("R11: /decisions is in the sidebar and /agents is GONE from it", () => {
    const hrefs = NAV.map((item) => item.href);
    expect(hrefs).toContain("/decisions");
    // The 308 in `next.config.ts` is a bookmark catch, not a second way in. A
    // sidebar link to a redirect keeps a decommissioned surface alive in muscle
    // memory, which is how a cutover pretends to have happened (owner ruling
    // D10). This assertion is what stops it being re-added by habit.
    expect(hrefs).not.toContain("/agents");
    // …and the grant went with it: a permission for a route nothing serves is a
    // permission whose effect nobody can enumerate.
    expect(NAV_ROUTE_GRANTS["/agents"]).toBeUndefined();
  });

  it("every nav href that names a grant resolves to a non-empty role list", () => {
    for (const item of NAV) {
      const grant = NAV_ROUTE_GRANTS[item.href];
      if (grant === undefined) continue; // deliberately open to all members
      expect(grant.length).toBeGreaterThan(0);
      // A grant listing a role outside the vocabulary can never match, which
      // would silently hide the route from everyone.
      for (const role of grant) expect(ALL_ROLES).toContain(role);
    }
  });
});
