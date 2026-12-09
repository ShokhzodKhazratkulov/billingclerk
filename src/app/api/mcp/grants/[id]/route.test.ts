import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  captureError: vi.fn(),
  logAction: vi.fn(),
  requireSession: vi.fn(),
  revokeMcpGrant: vi.fn(),
  withOrg: vi.fn(),
}));

vi.mock("@/lib/audit", () => ({ logAction: mocks.logAction }));
vi.mock("@/lib/mcp/grants", () => ({ revokeMcpGrant: mocks.revokeMcpGrant }));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));
vi.mock("@/lib/require-auth", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));

import { DELETE } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({
    user: { id: "user-1", email: "owner@example.com" },
  });
  mocks.revokeMcpGrant.mockResolvedValue({
    id: "grant-1",
    orgId: "org-1",
    clientId: "client-1",
    revokedAt: new Date("2026-08-03T12:00:00.000Z"),
  });
  mocks.withOrg.mockRejectedValue(new Error("audit database unavailable"));
});

describe("DELETE /api/mcp/grants/[id]", () => {
  it("returns success after revoke commits even if follow-up audit fails", async () => {
    const response = await DELETE(
      new Request("https://haulspan.app/api/mcp/grants/grant-1", {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: "grant-1" }) }
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.revokeMcpGrant).toHaveBeenCalledWith("user-1", "grant-1");
    expect(mocks.captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: "api.mcp.grants.DELETE.audit" })
    );
  });
});
