import { describe, expect, it } from "vitest";
import { GMAIL_VIEW_ROLES } from "@/lib/gmail/types";
import { canAccessRoute, NAV_ROUTE_GRANTS } from "@/lib/nav-access";

describe("Gmail navigation grant mirror", () => {
  it("keeps the Emails sidebar grant aligned with the server view roles", () => {
    expect(NAV_ROUTE_GRANTS["/emails"]).toEqual(GMAIL_VIEW_ROLES);
    for (const role of GMAIL_VIEW_ROLES) {
      expect(canAccessRoute(role, "/emails")).toBe(true);
    }
    expect(canAccessRoute("driver", "/emails")).toBe(false);
    expect(canAccessRoute("readonly", "/emails")).toBe(true);
  });
});

describe("settlements navigation grant mirror", () => {
  it("matches the settlement GET roles without sending driver/readonly to a guaranteed 403", () => {
    expect(NAV_ROUTE_GRANTS["/settlements"]).toEqual([
      "owner",
      "admin",
      "dispatcher",
      "accountant",
    ]);
    expect(canAccessRoute("owner", "/settlements")).toBe(true);
    expect(canAccessRoute("admin", "/settlements")).toBe(true);
    expect(canAccessRoute("dispatcher", "/settlements")).toBe(true);
    expect(canAccessRoute("accountant", "/settlements")).toBe(true);
    expect(canAccessRoute("driver", "/settlements")).toBe(false);
    expect(canAccessRoute("readonly", "/settlements")).toBe(false);
  });
});
