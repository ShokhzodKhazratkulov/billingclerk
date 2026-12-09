/**
 * requireRole — unit tests (requireOrgSession mocked; no DB, no HTTP).
 *
 * Covers the authorization matrix: session/org failures pass through untouched,
 * owner bypasses every allow-list, allowed roles pass, disallowed roles get a
 * 403 whose body names what was needed vs held (the client renders that).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";
import type { OrgSession } from "./require-auth";

vi.mock("./require-auth", () => ({
  requireOrgSession: vi.fn(),
}));

import { requireOrgSession } from "./require-auth";
import { requireRole } from "./require-role";

const mockedOrgSession = vi.mocked(requireOrgSession);

function org(role: string): OrgSession {
  return { userId: "u1", email: "u1@example.com", orgId: "org1", role };
}

beforeEach(() => {
  mockedOrgSession.mockReset();
});

describe("requireRole", () => {
  it("passes a 401/403 NextResponse from requireOrgSession straight through", async () => {
    const denied = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    mockedOrgSession.mockResolvedValue(denied);
    const result = await requireRole(["admin"]);
    expect(result).toBe(denied);
  });

  it("lets an allowed role through and returns the OrgSession unchanged", async () => {
    const session = org("dispatcher");
    mockedOrgSession.mockResolvedValue(session);
    const result = await requireRole(["dispatcher", "admin"]);
    expect(result).toBe(session);
  });

  it("owner bypasses the allow-list even when not listed", async () => {
    const session = org("owner");
    mockedOrgSession.mockResolvedValue(session);
    const result = await requireRole(["accountant"]);
    expect(result).toBe(session);
  });

  it("403s a role outside the allow-list, naming need vs have", async () => {
    mockedOrgSession.mockResolvedValue(org("readonly"));
    const result = await requireRole(["owner", "admin"]);
    expect(result).toBeInstanceOf(NextResponse);
    const res = result as NextResponse;
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({
      error: "Forbidden",
      need: ["owner", "admin"],
      have: "readonly",
    });
  });

  it("an empty allow-list denies every non-owner role", async () => {
    mockedOrgSession.mockResolvedValue(org("admin"));
    const result = await requireRole([]);
    expect((result as NextResponse).status).toBe(403);
  });
});
