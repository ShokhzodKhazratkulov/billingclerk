import { vi, describe, it, expect } from "vitest";

/**
 * Audit #19 — the invitation token-state decision (valid/used/expired/invalid)
 * is unauthenticated and pre-signup, so it's the gate the /accept-invite page
 * relies on before letting anyone start OAuth. Its only dependency is
 * prisma.invitation.findUnique; mock that and drive all four branches plus the
 * two edge cases (acceptedAt-takes-precedence, null expiresAt is valid).
 */
vi.mock("@/lib/db", () => ({ default: { invitation: { findUnique: vi.fn() } } }));

import prisma from "@/lib/db";
import { NextRequest } from "next/server";
import { GET } from "./route";

const findUnique = prisma.invitation.findUnique as unknown as ReturnType<typeof vi.fn>;

function req(token?: string) {
  const url = token
    ? `http://x/api/invitations/validate?token=${encodeURIComponent(token)}`
    : "http://x/api/invitations/validate";
  return new NextRequest(url);
}

describe("GET /api/invitations/validate", () => {
  it("no token param → invalid, and never queries the DB", async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: "invalid" });
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("token present but not found → invalid", async () => {
    findUnique.mockResolvedValueOnce(null);
    const res = await GET(req("nope"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: "invalid" });
  });

  it("acceptedAt set → used, even when expiresAt is ALSO already in the past", async () => {
    findUnique.mockResolvedValueOnce({
      email: "a@x.com",
      acceptedAt: new Date(Date.now() - 1000),
      expiresAt: new Date(Date.now() - 86_400_000), // past — must not flip this to "expired"
    });
    const res = await GET(req("used-token"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: "used", email: "a@x.com" });
  });

  it("acceptedAt null + expiresAt in the past → expired", async () => {
    findUnique.mockResolvedValueOnce({
      email: "b@x.com",
      acceptedAt: null,
      expiresAt: new Date(Date.now() - 86_400_000),
    });
    const res = await GET(req("expired-token"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: "expired", email: "b@x.com" });
  });

  it("acceptedAt null + expiresAt in the future → valid", async () => {
    findUnique.mockResolvedValueOnce({
      email: "c@x.com",
      acceptedAt: null,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const res = await GET(req("valid-token"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: "valid", email: "c@x.com" });
  });

  it("EDGE: acceptedAt null + expiresAt null → valid (must not throw on null expiry)", async () => {
    findUnique.mockResolvedValueOnce({
      email: "d@x.com",
      acceptedAt: null,
      expiresAt: null,
    });
    const res = await GET(req("no-expiry-token"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: "valid", email: "d@x.com" });
  });
});
