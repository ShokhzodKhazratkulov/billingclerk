import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  cookieValue: undefined as string | undefined,
  requireSession: vi.fn(),
  findMany: vi.fn(),
  findFirst: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === "bc_active_org" && mocks.cookieValue !== undefined
        ? { name, value: mocks.cookieValue }
        : undefined,
  })),
}));

vi.mock("@/lib/require-auth", () => ({
  ACTIVE_ORG_COOKIE: "bc_active_org",
  requireSession: mocks.requireSession,
}));

vi.mock("@/lib/db", () => ({
  default: {
    userOrganization: {
      findMany: mocks.findMany,
      findFirst: mocks.findFirst,
    },
  },
}));

import { GET, POST } from "./route";

const user = { id: "user-1", email: "user@example.com" };
const memberships = [
  {
    orgId: "org-a",
    role: "owner",
    org: { name: "Alpha Logistics" },
  },
  {
    orgId: "org-b",
    role: "dispatcher",
    org: { name: "Bravo Freight" },
  },
];

function post(body: unknown) {
  return new NextRequest("https://app.example.test/api/organizations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  mocks.cookieValue = undefined;
  mocks.requireSession.mockReset();
  mocks.findMany.mockReset();
  mocks.findFirst.mockReset();
  mocks.requireSession.mockResolvedValue({ user });
  mocks.findMany.mockResolvedValue(memberships);
  vi.stubEnv("NODE_ENV", "production");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/organizations", () => {
  it("lists only active memberships and honors a selected active organization", async () => {
    mocks.cookieValue = "org-b";

    const response = await GET();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      activeOrgId: "org-b",
      organizations: [
        { id: "org-a", name: "Alpha Logistics", role: "owner" },
        { id: "org-b", name: "Bravo Freight", role: "dispatcher" },
      ],
    });
    expect(mocks.findMany).toHaveBeenCalledWith({
      where: { userId: "user-1", status: "active" },
      orderBy: [{ createdAt: "asc" }, { orgId: "asc" }],
      select: {
        orgId: true,
        role: true,
        org: { select: { name: true } },
      },
    });
  });

  it("safely falls back to the first active membership for a stale cookie", async () => {
    mocks.cookieValue = "org-not-mine";

    const response = await GET();

    await expect(response.json()).resolves.toMatchObject({
      activeOrgId: "org-a",
    });
  });

  it("returns an empty organization set when the session has no active membership", async () => {
    mocks.findMany.mockResolvedValue([]);

    const response = await GET();

    await expect(response.json()).resolves.toEqual({
      activeOrgId: null,
      organizations: [],
    });
  });

  it("preserves the session gate response", async () => {
    mocks.requireSession.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );

    const response = await GET();

    expect(response.status).toBe(401);
    expect(mocks.findMany).not.toHaveBeenCalled();
  });
});

describe("POST /api/organizations", () => {
  it("sets a host-only production cookie after proving active membership", async () => {
    mocks.findFirst.mockResolvedValue({ orgId: "org-b" });

    const response = await POST(post({ orgId: "org-b" }));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      ok: true,
      activeOrgId: "org-b",
    });
    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: {
        userId: "user-1",
        orgId: "org-b",
        status: "active",
      },
      select: { orgId: true },
    });
    const setCookie = response.headers.get("set-cookie");
    expect(setCookie).toContain("bc_active_org=org-b");
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/Path=\//i);
    expect(setCookie).not.toMatch(/Domain=/i);
  });

  it("does not set Secure on the local-development cookie", async () => {
    vi.stubEnv("NODE_ENV", "development");
    mocks.findFirst.mockResolvedValue({ orgId: "org-a" });

    const response = await POST(post({ orgId: "org-a" }));

    expect(response.headers.get("set-cookie")).not.toMatch(/;\s*Secure/i);
  });

  it("cannot select an organization with no caller membership", async () => {
    mocks.findFirst.mockResolvedValue(null);

    const response = await POST(post({ orgId: "org-cross-tenant" }));

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(mocks.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: "user-1",
          orgId: "org-cross-tenant",
          status: "active",
        },
      })
    );
  });

  it("cannot select a suspended membership", async () => {
    mocks.findFirst.mockResolvedValue(null);

    const response = await POST(post({ orgId: "org-suspended" }));

    expect(response.status).toBe(404);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(mocks.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "active" }),
      })
    );
  });

  it("rejects malformed organization identifiers before querying membership", async () => {
    const response = await POST(post({ orgId: "../org-a" }));

    expect(response.status).toBe(400);
    expect(mocks.findFirst).not.toHaveBeenCalled();
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});
