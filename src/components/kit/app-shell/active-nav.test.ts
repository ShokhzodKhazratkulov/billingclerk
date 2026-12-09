import { describe, expect, it } from "vitest";
import { getActiveNavKey, isNavHrefActive } from "./active-nav";

describe("isNavHrefActive (mirrors legacy app-shell.tsx isActive())", () => {
  it("matches \"/\" only when the pathname is exactly \"/\"", () => {
    expect(isNavHrefActive("/", "/")).toBe(true);
    expect(isNavHrefActive("/", "/dispatch")).toBe(false);
  });

  it("matches other hrefs by prefix", () => {
    expect(isNavHrefActive("/dispatch", "/dispatch")).toBe(true);
    expect(isNavHrefActive("/dispatch", "/dispatch/123")).toBe(true);
    expect(isNavHrefActive("/dispatch", "/billing")).toBe(false);
  });
});

describe("getActiveNavKey", () => {
  const hrefs = ["/", "/dispatch", "/billing", "/settings"];

  it("resolves the root route only for the exact root pathname", () => {
    expect(getActiveNavKey("/", hrefs)).toBe("/");
  });

  it("resolves a nested route to its parent nav href", () => {
    expect(getActiveNavKey("/dispatch/123/detail", hrefs)).toBe("/dispatch");
  });

  it("returns undefined when nothing matches", () => {
    expect(getActiveNavKey("/unknown-route", hrefs)).toBeUndefined();
  });

  it("picks the LONGEST matching prefix when more than one href is a prefix match", () => {
    // Artificial nested hrefs — NAV itself has no nested routes today, but
    // the resolver must not pick an arbitrary/first match when more than
    // one href is a prefix of the pathname.
    expect(getActiveNavKey("/billing/invoices/1", ["/billing", "/billing/invoices"])).toBe(
      "/billing/invoices"
    );
  });
});
