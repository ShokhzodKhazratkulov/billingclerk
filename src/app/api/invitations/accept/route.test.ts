import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  token: "invite-token",
  requireSession: vi.fn(),
  provision: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === "invite_token" && mocks.token
        ? { name, value: mocks.token }
        : undefined,
  })),
}));

vi.mock("@/lib/auth", () => ({
  INVITE_TOKEN_COOKIE: "invite_token",
  provisionFromInviteToken: mocks.provision,
}));

vi.mock("@/lib/require-auth", () => ({
  ACTIVE_ORG_COOKIE: "bc_active_org",
  requireSession: mocks.requireSession,
}));

vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));

import { POST } from "./route";

beforeEach(() => {
  mocks.token = "invite-token";
  mocks.requireSession.mockReset();
  mocks.provision.mockReset();
  mocks.captureError.mockReset();
  mocks.requireSession.mockResolvedValue({
    user: { id: "user-1", email: "driver@example.com" },
  });
  mocks.provision.mockResolvedValue("org-pilot");
  vi.stubEnv("NODE_ENV", "production");
});

afterEach(() => vi.unstubAllEnvs());

describe("POST /api/invitations/accept", () => {
  it("consumes the exact token and selects the provisioned organization", async () => {
    const response = await POST();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.provision).toHaveBeenCalledWith(
      "user-1",
      "driver@example.com",
      "invite-token"
    );
    const cookies = response.headers.getSetCookie().join("\n");
    expect(cookies).toContain("bc_active_org=org-pilot");
    expect(cookies).toContain("invite_token=");
    expect(cookies).toMatch(/HttpOnly/i);
    expect(cookies).toMatch(/Secure/i);
  });

  it("fails closed when the invitation cookie is absent", async () => {
    mocks.token = "";

    const response = await POST();

    expect(response.status).toBe(400);
    expect(mocks.provision).not.toHaveBeenCalled();
  });

  it("does not select an org when token ownership or validity fails", async () => {
    mocks.provision.mockResolvedValue(null);

    const response = await POST();

    expect(response.status).toBe(403);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("preserves the authenticated-session gate", async () => {
    mocks.requireSession.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );

    const response = await POST();

    expect(response.status).toBe(401);
    expect(mocks.provision).not.toHaveBeenCalled();
  });
});
