import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  session,
  requireOrgSession,
  requireRole,
  getLoadboardRoster,
  setLoadboardRoster,
} = vi.hoisted(() => {
  const session = { orgId: "org-1", userId: "u1", email: "dispatcher@example.com", role: "dispatcher" };
  return {
    session,
    requireOrgSession: vi.fn(async () => session),
    requireRole: vi.fn(async () => session),
    getLoadboardRoster: vi.fn(async () => ({ driverIds: null as string[] | null })),
    setLoadboardRoster: vi.fn(async (_actor: unknown, driverIds: string[]) => ({ driverIds })),
  };
});

vi.mock("@/lib/require-auth", () => ({ requireOrgSession }));
vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/loadboard-roster", () => ({
  getLoadboardRoster,
  setLoadboardRoster,
  InvalidLoadboardRosterError: class InvalidLoadboardRosterError extends Error {},
}));

import { NextRequest, NextResponse } from "next/server";
import { GET, PATCH } from "./route";

function patch(body: unknown) {
  return new NextRequest("http://localhost/api/loadboard-roster", {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireOrgSession.mockResolvedValue(session);
  requireRole.mockResolvedValue(session);
  getLoadboardRoster.mockResolvedValue({ driverIds: null });
});

describe("GET /api/loadboard-roster", () => {
  it("returns absent-row default-all semantics to any org member", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ driverIds: null });
    expect(getLoadboardRoster).toHaveBeenCalledWith("org-1");
  });
});

describe("PATCH /api/loadboard-roster", () => {
  it("allows the governed roles and persists the selected ids", async () => {
    const response = await PATCH(patch({ driverIds: ["d1", "d2"] }));
    expect(response.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["owner", "admin", "dispatcher"]);
    expect(setLoadboardRoster).toHaveBeenCalledWith(session, ["d1", "d2"]);
  });

  it("returns a role denial without writing", async () => {
    requireRole.mockResolvedValueOnce(
      NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never
    );
    const response = await PATCH(patch({ driverIds: ["d1"] }));
    expect(response.status).toBe(403);
    expect(setLoadboardRoster).not.toHaveBeenCalled();
  });

  it("rejects duplicate or oversized driver selections", async () => {
    expect((await PATCH(patch({ driverIds: ["d1", "d1"] }))).status).toBe(400);
    expect((await PATCH(patch({ driverIds: Array.from({ length: 251 }, (_, i) => `d${i}`) }))).status).toBe(400);
    expect(setLoadboardRoster).not.toHaveBeenCalled();
  });
});
