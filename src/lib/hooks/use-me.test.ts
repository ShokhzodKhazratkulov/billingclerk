import { describe, it, expect } from "vitest";
import { canAccessSection } from "./use-me";

// The client gate MUST mirror require-role.ts, never exceed it:
//   team  → requireRole(["admin"])  (owner bypasses)
//   api   → requireRole(["admin"])  (owner bypasses)
describe("canAccessSection", () => {
  it("grants owner + admin both gated sections", () => {
    for (const section of ["team", "api"] as const) {
      expect(canAccessSection("owner", section)).toBe(true);
      expect(canAccessSection("admin", section)).toBe(true);
    }
  });

  it("denies dispatcher/accountant/driver/readonly (server would 403)", () => {
    for (const role of ["dispatcher", "accountant", "driver", "readonly"]) {
      expect(canAccessSection(role, "team")).toBe(false);
      expect(canAccessSection(role, "api")).toBe(false);
    }
  });

  it("denies an unknown or missing role (fail-closed)", () => {
    expect(canAccessSection(undefined, "team")).toBe(false);
    expect(canAccessSection("", "api")).toBe(false);
    expect(canAccessSection("bogus", "team")).toBe(false);
  });
});
