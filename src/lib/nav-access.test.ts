import { describe, expect, it } from "vitest";
import { OPERATIONS_INBOX_VIEW_ROLES } from "@/lib/operations-inbox/contract";
import { canAccessRoute, NAV_ROUTE_GRANTS } from "./nav-access";

it.each(["driver", "legacy-superuser", "", undefined])("withholds all office navigation from %s, including unlisted routes", (role) => {
  for (const href of ["/", "/dispatch", "/settings", "/billing", "/emails", "/new-office-route"]) {
    expect(canAccessRoute(role, href)).toBe(false);
  }
});

describe("NAV_ROUTE_GRANTS — /inbox (driver messages, owner ruling 2026-09-10)", () => {
  it("matches OPERATIONS_INBOX_VIEW_ROLES exactly", () => {
    expect(NAV_ROUTE_GRANTS["/inbox"]).toEqual(OPERATIONS_INBOX_VIEW_ROLES);
    expect(NAV_ROUTE_GRANTS["/inbox"]).toEqual(["owner", "admin", "dispatcher"]);
  });

  it("owner/admin/dispatcher may see the link", () => {
    expect(canAccessRoute("owner", "/inbox")).toBe(true);
    expect(canAccessRoute("admin", "/inbox")).toBe(true);
    expect(canAccessRoute("dispatcher", "/inbox")).toBe(true);
  });

  it("accountant, driver, and readonly must NOT see the link", () => {
    expect(canAccessRoute("accountant", "/inbox")).toBe(false);
    expect(canAccessRoute("driver", "/inbox")).toBe(false);
    expect(canAccessRoute("readonly", "/inbox")).toBe(false);
    expect(canAccessRoute(undefined, "/inbox")).toBe(false);
  });
});

describe("NAV_ROUTE_GRANTS — /decisions/evidence (adversarial-review finding 4)", () => {
  it("is gated to owner/admin, matching the routes' own requireRole tiers", () => {
    expect(NAV_ROUTE_GRANTS["/decisions/evidence"]).toEqual(["owner", "admin"]);
  });

  it("canAccessRoute allows owner/admin and denies every other role", () => {
    expect(canAccessRoute("owner", "/decisions/evidence")).toBe(true);
    expect(canAccessRoute("admin", "/decisions/evidence")).toBe(true);
    expect(canAccessRoute("dispatcher", "/decisions/evidence")).toBe(false);
    expect(canAccessRoute("accountant", "/decisions/evidence")).toBe(false);
    expect(canAccessRoute(undefined, "/decisions/evidence")).toBe(false);
  });
});

describe("NAV_ROUTE_GRANTS — /trips", () => {
  it("matches the server's office-only Trip read grant", () => {
    expect(NAV_ROUTE_GRANTS["/trips"]).toEqual([
      "owner",
      "admin",
      "dispatcher",
      "accountant",
    ]);
    expect(canAccessRoute("owner", "/trips")).toBe(true);
    expect(canAccessRoute("dispatcher", "/trips")).toBe(true);
    expect(canAccessRoute("accountant", "/trips")).toBe(true);
    expect(canAccessRoute("driver", "/trips")).toBe(false);
    expect(canAccessRoute("readonly", "/trips")).toBe(false);
  });
});

describe("NAV_ROUTE_GRANTS — /safety/roadside (SAF-5, refute F5 / C-61)", () => {
  it("matches the roadside GET routes' requireRole list — driver is the ONE member excluded", () => {
    expect(NAV_ROUTE_GRANTS["/safety/roadside"]).toEqual(["owner", "admin", "dispatcher", "accountant", "readonly"]);
    expect(canAccessRoute("driver", "/safety/roadside")).toBe(false);
    expect(canAccessRoute("readonly", "/safety/roadside")).toBe(true);
    expect(canAccessRoute("accountant", "/safety/roadside")).toBe(true);
    expect(canAccessRoute("dispatcher", "/safety/roadside")).toBe(true);
    expect(canAccessRoute("owner", "/safety/roadside")).toBe(true);
    expect(canAccessRoute(undefined, "/safety/roadside")).toBe(false);
  });
});

describe("NAV_ROUTE_GRANTS — /claims (SAF-4a)", () => {
  it("matches the claims GET routes' office grant and excludes drivers", () => {
    expect(NAV_ROUTE_GRANTS["/claims"]).toEqual([
      "owner",
      "admin",
      "dispatcher",
      "accountant",
      "readonly",
    ]);
    expect(canAccessRoute("driver", "/claims")).toBe(false);
    expect(canAccessRoute("readonly", "/claims")).toBe(true);
    expect(canAccessRoute(undefined, "/claims")).toBe(false);
  });
});

describe("NAV_ROUTE_GRANTS — /safety/accidents (SAF-6)", () => {
  it("matches the accident GET routes and excludes drivers", () => {
    expect(NAV_ROUTE_GRANTS["/safety/accidents"]).toEqual([
      "owner",
      "admin",
      "dispatcher",
      "accountant",
      "readonly",
    ]);
    expect(canAccessRoute("owner", "/safety/accidents")).toBe(true);
    expect(canAccessRoute("admin", "/safety/accidents")).toBe(true);
    expect(canAccessRoute("dispatcher", "/safety/accidents")).toBe(true);
    expect(canAccessRoute("accountant", "/safety/accidents")).toBe(true);
    expect(canAccessRoute("readonly", "/safety/accidents")).toBe(true);
    expect(canAccessRoute("driver", "/safety/accidents")).toBe(false);
    expect(canAccessRoute(undefined, "/safety/accidents")).toBe(false);
  });
});

describe("/fleet nav grant (FLT-9)", () => {
  it("mirrors FLEET_READ_ROLES: every office role sees the link, a driver does not", () => {
    expect(NAV_ROUTE_GRANTS["/fleet"]).toEqual(["owner", "admin", "dispatcher", "accountant", "readonly"]);
    for (const role of ["owner", "admin", "dispatcher", "accountant", "readonly"]) {
      expect(canAccessRoute(role, "/fleet")).toBe(true);
    }
    expect(canAccessRoute("driver", "/fleet")).toBe(false);
    expect(canAccessRoute(undefined, "/fleet")).toBe(false);
  });
});
