/**
 * requireSession / requireOrgSession — unit tests (better-auth, next/headers,
 * and prisma all mocked; no DB, no HTTP).
 *
 * These are the fail-closed gates in front of every data route. Covers: 401 on
 * no session, 403 on a session with no active org membership, the happy-path
 * OrgSession shape, and the orphan-lockout self-heal — a user with a pending
 * invite gets provisioned on the fly, and a heal that itself throws must fall
 * through to 403 rather than crash the request.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const headerState = vi.hoisted(() => ({
  activeOrgId: undefined as string | undefined,
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === "bc_active_org" && headerState.activeOrgId !== undefined
        ? { name, value: headerState.activeOrgId }
        : undefined,
  })),
}));

vi.mock("./auth", () => ({
  auth: { api: { getSession: vi.fn() } },
  provisionFromPendingInvite: vi.fn(),
}));

vi.mock("./db", () => ({
  default: { userOrganization: { findFirst: vi.fn() } },
}));

import { auth, provisionFromPendingInvite } from "./auth";
import prisma from "./db";
import { requireSession, requireOrgSession, requireMemberSession } from "./require-auth";

const getSession = vi.mocked(auth.api.getSession);
const provision = vi.mocked(provisionFromPendingInvite);
const findFirst = vi.mocked(prisma.userOrganization.findFirst);

const user = { id: "u1", email: "u1@example.com" };
const membership = { orgId: "org1", role: "dispatcher", userId: "u1", status: "active" };

beforeEach(() => {
  headerState.activeOrgId = undefined;
  getSession.mockReset();
  provision.mockReset();
  findFirst.mockReset();
});

describe("requireSession", () => {
  it("401s when there is no session", async () => {
    getSession.mockResolvedValue(null as never);
    const result = await requireSession();
    expect(result).toBeInstanceOf(NextResponse);
    expect((result as NextResponse).status).toBe(401);
  });

  it("401s when the session exists but has no user", async () => {
    getSession.mockResolvedValue({ user: null } as never);
    const result = await requireSession();
    expect((result as NextResponse).status).toBe(401);
  });

  it("returns the session when the user is present", async () => {
    const session = { user };
    getSession.mockResolvedValue(session as never);
    await expect(requireSession()).resolves.toBe(session);
  });
});

describe("requireOrgSession", () => {
  it.each(["driver", "legacy-superuser", "", "Owner"])("denies office data to %s even with an active membership", async (role) => {
    getSession.mockResolvedValue({ user } as never);
    findFirst.mockResolvedValue({ ...membership, role } as never);
    const result = await requireOrgSession();
    expect(result).toBeInstanceOf(NextResponse);
    expect((result as NextResponse).status).toBe(403);
  });

  it("keeps the native/self resolver available to a driver", async () => {
    getSession.mockResolvedValue({ user } as never);
    findFirst.mockResolvedValue({ ...membership, role: "driver" } as never);
    await expect(requireMemberSession()).resolves.toMatchObject({ role: "driver", userId: "u1", orgId: "org1" });
  });

  it("does not fall back to an owner membership when the selected company is driver-only", async () => {
    headerState.activeOrgId = "driver-org";
    getSession.mockResolvedValue({ user } as never);
    findFirst.mockResolvedValueOnce({ ...membership, orgId: "driver-org", role: "driver" } as never);
    const result = await requireOrgSession();
    expect((result as NextResponse).status).toBe(403);
    expect(findFirst).toHaveBeenCalledTimes(1);
  });

  it("401s when there is no session (never touches the DB)", async () => {
    getSession.mockResolvedValue(null as never);
    const result = await requireOrgSession();
    expect((result as NextResponse).status).toBe(401);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("resolves the first ACTIVE membership into an OrgSession", async () => {
    getSession.mockResolvedValue({ user } as never);
    findFirst.mockResolvedValue(membership as never);
    await expect(requireOrgSession()).resolves.toEqual({
      userId: "u1",
      email: "u1@example.com",
      orgId: "org1",
      role: "dispatcher",
    });
    // Suspended memberships grant no access — the query itself must filter.
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "u1", status: "active" } })
    );
  });

  it("uses a selected organization only when it is the caller's active membership", async () => {
    headerState.activeOrgId = "org2";
    getSession.mockResolvedValue({ user } as never);
    findFirst.mockResolvedValue({
      ...membership,
      orgId: "org2",
      role: "accountant",
    } as never);

    await expect(requireOrgSession()).resolves.toEqual({
      userId: "u1",
      email: "u1@example.com",
      orgId: "org2",
      role: "accountant",
    });
    expect(findFirst).toHaveBeenCalledTimes(1);
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        userId: "u1",
        orgId: "org2",
        status: "active",
      },
    });
  });

  it("falls back to the first active membership for a stale or cross-org cookie", async () => {
    headerState.activeOrgId = "org-not-mine";
    getSession.mockResolvedValue({ user } as never);
    findFirst
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(membership as never);

    await expect(requireOrgSession()).resolves.toEqual({
      userId: "u1",
      email: "u1@example.com",
      orgId: "org1",
      role: "dispatcher",
    });
    expect(findFirst).toHaveBeenNthCalledWith(1, {
      where: {
        userId: "u1",
        orgId: "org-not-mine",
        status: "active",
      },
    });
    expect(findFirst).toHaveBeenNthCalledWith(2, {
      where: { userId: "u1", status: "active" },
      orderBy: [{ createdAt: "asc" }, { orgId: "asc" }],
    });
  });

  it("never puts a malformed cookie value into the selected-membership query", async () => {
    headerState.activeOrgId = "../org2";
    getSession.mockResolvedValue({ user } as never);
    findFirst.mockResolvedValue(membership as never);

    await expect(requireOrgSession()).resolves.toMatchObject({ orgId: "org1" });
    expect(findFirst).toHaveBeenCalledTimes(1);
    expect(findFirst).toHaveBeenCalledWith({
      where: { userId: "u1", status: "active" },
      orderBy: [{ createdAt: "asc" }, { orgId: "asc" }],
    });
  });

  it("403s when the user has no active membership and no pending invite", async () => {
    getSession.mockResolvedValue({ user } as never);
    findFirst.mockResolvedValue(null as never);
    provision.mockResolvedValue(null as never);
    const result = await requireOrgSession();
    expect((result as NextResponse).status).toBe(403);
  });

  it("self-heals a pending-invite orphan: provisions, re-reads, succeeds", async () => {
    getSession.mockResolvedValue({ user } as never);
    findFirst.mockResolvedValueOnce(null as never).mockResolvedValueOnce(membership as never);
    provision.mockResolvedValue("org1" as never);
    const result = await requireOrgSession();
    expect(result).toEqual({ userId: "u1", email: "u1@example.com", orgId: "org1", role: "dispatcher" });
    expect(provision).toHaveBeenCalledWith("u1", "u1@example.com");
  });

  it("falls through to 403 (does not throw) when the self-heal itself errors", async () => {
    getSession.mockResolvedValue({ user } as never);
    findFirst.mockResolvedValue(null as never);
    provision.mockRejectedValue(new Error("db blip"));
    const result = await requireOrgSession();
    expect((result as NextResponse).status).toBe(403);
  });

  it("does not re-read when provisioning finds nothing to heal", async () => {
    getSession.mockResolvedValue({ user } as never);
    findFirst.mockResolvedValue(null as never);
    provision.mockResolvedValue(null as never);
    await requireOrgSession();
    expect(findFirst).toHaveBeenCalledTimes(1);
  });
});
