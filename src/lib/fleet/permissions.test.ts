import { describe, expect, it } from "vitest";
import { canManageFleet, canRetireFleet, canViewFleet } from "./permissions";
import { FLEET_READ_ROLES, FLEET_RETIRE_ROLES, FLEET_WRITE_ROLES } from "./route-support";

describe("fleet permission mirrors (FLT-9) stay in lockstep with the route grants", () => {
  it("view = owner + every FLEET_READ_ROLES member; driver and unknown denied", () => {
    expect(canViewFleet("owner")).toBe(true);
    for (const role of FLEET_READ_ROLES) expect(canViewFleet(role)).toBe(true);
    expect(canViewFleet("driver")).toBe(false);
    expect(canViewFleet(undefined)).toBe(false);
    expect(canViewFleet("superuser")).toBe(false);
  });
  it("manage = owner + FLEET_WRITE_ROLES", () => {
    expect(canManageFleet("owner")).toBe(true);
    for (const role of FLEET_WRITE_ROLES) expect(canManageFleet(role)).toBe(true);
    expect(canManageFleet("accountant")).toBe(false);
    expect(canManageFleet("readonly")).toBe(false);
  });
  it("retire = owner + FLEET_RETIRE_ROLES (admin only)", () => {
    expect(canRetireFleet("owner")).toBe(true);
    for (const role of FLEET_RETIRE_ROLES) expect(canRetireFleet(role)).toBe(true);
    expect(canRetireFleet("dispatcher")).toBe(false);
  });
});
