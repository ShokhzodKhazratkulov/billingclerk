import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  canPlanTrips,
  canViewTripPay,
  canViewTripPayPolicy,
  canWriteTripPay,
  canWriteTripPayPolicy,
  TRIP_PAY_VIEW_ROLES,
  TRIP_PAY_WRITE_ROLES,
  TRIP_PLANNING_ROLES,
  TRIP_POLICY_VIEW_ROLES,
  TRIP_POLICY_WRITE_ROLES,
} from "./permissions";

/** requireRole([...]) lists per exported HTTP method, read from the real route. */
function routeRoles(path: string): Record<string, string[]> {
  const source = readFileSync(resolve(process.cwd(), path), "utf8");
  const entries: Record<string, string[]> = {};
  for (const block of source.split("export async function ").slice(1)) {
    const method = block.slice(0, block.indexOf("("));
    const roles = /requireRole\(\[([^\]]*)\]\)/.exec(block);
    if (roles) {
      entries[method] = roles[1]
        .split(",")
        .map((role) => role.trim().replaceAll('"', ""))
        .filter(Boolean);
    }
  }
  return entries;
}

describe("Trip planning role policy", () => {
  it("mirrors the server owner bypass plus admin and dispatcher grants", () => {
    expect(TRIP_PLANNING_ROLES).toEqual(["owner", "admin", "dispatcher"]);
    for (const role of TRIP_PLANNING_ROLES) expect(canPlanTrips(role)).toBe(true);
  });

  it.each(["accountant", "driver", "readonly", undefined, null])(
    "keeps %s read-only",
    (role) => expect(canPlanTrips(role)).toBe(false)
  );
});

describe("Trip driver-pay role mirror", () => {
  const compensation = routeRoles("src/app/api/trips/[id]/compensation/route.ts");
  const preview = routeRoles("src/app/api/trips/[id]/compensation/preview/route.ts");

  it("mirrors the compensation READ routes exactly, plus the owner bypass", () => {
    expect(compensation.GET).toEqual(["admin", "dispatcher", "accountant"]);
    expect(preview.POST).toEqual(["admin", "dispatcher", "accountant"]);
    expect([...TRIP_PAY_VIEW_ROLES]).toEqual(["owner", ...compensation.GET]);
  });

  it("mirrors the confirm and void routes, which exclude dispatcher", () => {
    expect(compensation.POST).toEqual(["admin", "accountant"]);
    expect(compensation.DELETE).toEqual(["admin", "accountant"]);
    expect([...TRIP_PAY_WRITE_ROLES]).toEqual(["owner", ...compensation.POST]);
    expect(TRIP_PAY_WRITE_ROLES).not.toContain("dispatcher");
    expect(canWriteTripPay("dispatcher")).toBe(false);
    expect(canViewTripPay("dispatcher")).toBe(true);
  });

  it.each(["owner", "admin", "accountant"])("lets %s confirm and void", (role) => {
    expect(canWriteTripPay(role)).toBe(true);
    expect(canViewTripPay(role)).toBe(true);
  });

  it.each(["driver", "readonly", undefined, null])("keeps %s out of Trip pay", (role) => {
    expect(canViewTripPay(role)).toBe(false);
    expect(canWriteTripPay(role)).toBe(false);
  });
});

describe("Trip pay POLICY role mirror", () => {
  const policies = routeRoles("src/app/api/trips/compensation-policies/route.ts");

  it("mirrors the policy list read exactly, plus the owner bypass", () => {
    expect(policies.GET).toEqual(["admin", "dispatcher", "accountant"]);
    expect([...TRIP_POLICY_VIEW_ROLES]).toEqual(["owner", ...policies.GET]);
  });

  it("mirrors the admin-ONLY revise and end routes", () => {
    expect(policies.POST).toEqual(["admin"]);
    expect(policies.DELETE).toEqual(["admin"]);
    expect([...TRIP_POLICY_WRITE_ROLES]).toEqual(["owner", ...policies.POST]);
  });

  it("keeps policy writes narrower than the per-Trip confirm/void grant", () => {
    // An accountant may confirm one Trip's pay but may NOT rewrite the policy
    // that decides every Trip's pay — the route says so, and so does the mirror.
    expect(canWriteTripPay("accountant")).toBe(true);
    expect(canWriteTripPayPolicy("accountant")).toBe(false);
    expect(canViewTripPayPolicy("accountant")).toBe(true);
  });

  it.each(["dispatcher", "accountant"])("lets %s read policies but never write one", (role) => {
    expect(canViewTripPayPolicy(role)).toBe(true);
    expect(canWriteTripPayPolicy(role)).toBe(false);
  });

  it.each(["owner", "admin"])("lets %s revise and end a policy", (role) => {
    expect(canViewTripPayPolicy(role)).toBe(true);
    expect(canWriteTripPayPolicy(role)).toBe(true);
  });

  it.each(["driver", "readonly", undefined, null])(
    "keeps %s out of Trip pay policies entirely",
    (role) => {
      expect(canViewTripPayPolicy(role)).toBe(false);
      expect(canWriteTripPayPolicy(role)).toBe(false);
    }
  );

  it("keeps both policy writes behind the org Trip write switch", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/app/api/trips/compensation-policies/route.ts"),
      "utf8"
    );
    const writes = source.split("export async function ").filter(
      (block) => block.startsWith("POST") || block.startsWith("DELETE")
    );

    expect(writes).toHaveLength(2);
    for (const block of writes) expect(block).toContain("requireTripWritesEnabledTx");
  });
});
