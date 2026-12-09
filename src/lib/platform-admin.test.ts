import { describe, it, expect, afterEach } from "vitest";
import { isPlatformAdmin } from "./platform-admin";

/**
 * Audit #3 — platform-admin allowlist gate. Must FAIL-CLOSED: an unset or empty
 * PLATFORM_ADMIN_EMAILS denies everyone (never opens the gate), and matching is
 * case/whitespace-insensitive.
 */
const saved = process.env.PLATFORM_ADMIN_EMAILS;

afterEach(() => {
  if (saved === undefined) delete process.env.PLATFORM_ADMIN_EMAILS;
  else process.env.PLATFORM_ADMIN_EMAILS = saved;
});

describe("isPlatformAdmin", () => {
  it("unset allowlist denies everyone (fail-closed)", () => {
    delete process.env.PLATFORM_ADMIN_EMAILS;
    expect(isPlatformAdmin("a@x.com")).toBe(false);
  });

  it("empty-string allowlist denies everyone", () => {
    process.env.PLATFORM_ADMIN_EMAILS = "";
    expect(isPlatformAdmin("a@x.com")).toBe(false);
  });

  it("whitespace/comma-only allowlist denies everyone", () => {
    process.env.PLATFORM_ADMIN_EMAILS = " , , ";
    expect(isPlatformAdmin("a@x.com")).toBe(false);
  });

  it("matches a listed email, case- and space-insensitively", () => {
    process.env.PLATFORM_ADMIN_EMAILS = "a@x.com,b@y.com";
    expect(isPlatformAdmin("a@x.com")).toBe(true);
    expect(isPlatformAdmin("A@X.com ")).toBe(true);
    expect(isPlatformAdmin(" b@y.com")).toBe(true);
  });

  it("rejects an email not in the list", () => {
    process.env.PLATFORM_ADMIN_EMAILS = "a@x.com,b@y.com";
    expect(isPlatformAdmin("c@z.com")).toBe(false);
  });

  it("null/undefined/empty email → false", () => {
    process.env.PLATFORM_ADMIN_EMAILS = "a@x.com";
    expect(isPlatformAdmin(null)).toBe(false);
    expect(isPlatformAdmin(undefined)).toBe(false);
    expect(isPlatformAdmin("")).toBe(false);
  });
});
