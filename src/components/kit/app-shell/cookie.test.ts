import { describe, expect, it } from "vitest";
import {
  SIDEBAR_COOKIE_NAME,
  SIDEBAR_COOKIE_MAX_AGE_SECONDS,
  isSidebarCollapsedCookieValue,
  sidebarCookieHeaderValue,
} from "./cookie";

describe("kit/app-shell cookie contract (plan §5 P1 — D-57 SSR-stable collapse)", () => {
  it("treats exactly \"1\" as collapsed", () => {
    expect(isSidebarCollapsedCookieValue("1")).toBe(true);
  });

  it("treats missing/undefined/null as expanded", () => {
    expect(isSidebarCollapsedCookieValue(undefined)).toBe(false);
    expect(isSidebarCollapsedCookieValue(null)).toBe(false);
  });

  it("treats \"0\" and any garbage value as expanded (never throws)", () => {
    expect(isSidebarCollapsedCookieValue("0")).toBe(false);
    expect(isSidebarCollapsedCookieValue("true")).toBe(false);
    expect(isSidebarCollapsedCookieValue("")).toBe(false);
    expect(isSidebarCollapsedCookieValue("garbage")).toBe(false);
  });

  it("writes a Set-Cookie-shaped string carrying the same cookie name", () => {
    const written = sidebarCookieHeaderValue(true);
    expect(written).toContain(`${SIDEBAR_COOKIE_NAME}=1`);
    expect(written).toContain("path=/");
    expect(written).toContain(`max-age=${SIDEBAR_COOKIE_MAX_AGE_SECONDS}`);
  });

  it("write/read round-trips for both states", () => {
    for (const collapsed of [true, false]) {
      const written = sidebarCookieHeaderValue(collapsed);
      const [pair] = written.split(";");
      const [, value] = pair.split("=");
      expect(isSidebarCollapsedCookieValue(value)).toBe(collapsed);
    }
  });
});
