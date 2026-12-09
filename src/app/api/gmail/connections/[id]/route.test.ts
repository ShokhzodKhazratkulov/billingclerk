import { beforeEach, describe, expect, it, vi } from "vitest";

const session = {
  orgId: "org-a",
  userId: "user-owner",
  role: "owner",
  email: "owner@test.example",
};

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  requireAccess: vi.fn(),
  decrypt: vi.fn(),
  revoke: vi.fn(),
  updateMany: vi.fn(),
  pauseCustomerUpdates: vi.fn(),
  pauseArSendAuthorization: vi.fn(),
  logAction: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({
  requireRole: (...args: unknown[]) => mocks.requireRole(...args),
}));
vi.mock("@/lib/gmail/access", () => ({
  requireGmailConnectionAccess: (...args: unknown[]) =>
    mocks.requireAccess(...args),
}));
vi.mock("@/lib/gmail/client", () => ({
  decryptRefreshTokenForRevocation: (...args: unknown[]) =>
    mocks.decrypt(...args),
  revokeGoogleToken: (...args: unknown[]) => mocks.revoke(...args),
}));
vi.mock("@/lib/gmail/customer-update-policy", () => ({
  pauseCustomerUpdatesForConnectionTx: (...args: unknown[]) =>
    mocks.pauseCustomerUpdates(...args),
}));
vi.mock("@/lib/ar-agent/send-authorization", () => ({
  pauseArSendAuthorizationForConnectionTx: (...args: unknown[]) =>
    mocks.pauseArSendAuthorization(...args),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: async (
    orgId: string,
    run: (tx: {
      gmailConnection: { updateMany: typeof mocks.updateMany };
    }) => unknown
  ) => {
    expect(orgId).toBe("org-a");
    return run({ gmailConnection: { updateMany: mocks.updateMany } });
  },
}));
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => mocks.logAction(...args),
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => mocks.captureError(...args),
}));

import { DELETE } from "@/app/api/gmail/connections/[id]/route";

const params = { params: Promise.resolve({ id: "conn-a" }) };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(session);
  mocks.requireAccess.mockResolvedValue({
    ok: true,
    connection: { id: "conn-a" },
  });
  mocks.decrypt.mockResolvedValue("refresh-token");
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mocks.pauseCustomerUpdates.mockResolvedValue(1);
  mocks.pauseArSendAuthorization.mockResolvedValue(1);
  mocks.logAction.mockResolvedValue(undefined);
  mocks.revoke.mockResolvedValue(undefined);
});

describe("DELETE /api/gmail/connections/:id", () => {
  it("disables the AR send authorization in the SAME tx as the token wipe", async () => {
    // C-18 hygiene: an unattended collections authorization must not outlive the
    // mailbox it sends from, or the settings screen reads "enabled, healthy"
    // against a dead mailbox until the next send happens to fail. Same tx as the
    // wipe, so the two can never diverge.
    const response = await DELETE(new Request("https://app.test"), params);
    expect(response.status).toBe(200);
    expect(mocks.pauseArSendAuthorization).toHaveBeenCalledWith(
      expect.anything(),
      "org-a",
      "conn-a"
    );
  });

  it("does NOT touch the AR authorization when the connection matched zero rows", async () => {
    // NEGATIVE CONTROL for the guard: the pause lives inside `if (count > 0)`.
    // Moving it outside would disable another org's… no — would disable THIS
    // org's authorization on a request that changed nothing at all.
    mocks.updateMany.mockResolvedValue({ count: 0 });
    await DELETE(new Request("https://app.test"), params);
    expect(mocks.pauseArSendAuthorization).not.toHaveBeenCalled();
  });

  it("wipes local credentials before best-effort provider revocation", async () => {
    const response = await DELETE(new Request("https://app.test"), params);

    expect(response.status).toBe(200);
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: "conn-a", orgId: "org-a" },
      data: {
        status: "Revoked",
        accessTokenEnc: null,
        refreshTokenEnc: null,
        accessTokenExpiresAt: null,
        historyId: null,
        watchExpiresAt: null,
        lastErrorCode: null,
        lastErrorAt: null,
        tokenVersion: { increment: 1 },
      },
    });
    expect(mocks.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.pauseCustomerUpdates.mock.invocationCallOrder[0]
    );
    expect(mocks.pauseCustomerUpdates).toHaveBeenCalledWith(
      expect.objectContaining({
        gmailConnection: expect.any(Object),
      }),
      "org-a",
      "conn-a"
    );
    expect(mocks.pauseCustomerUpdates.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.revoke.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER
    );
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it.each([
    {
      name: "missing refresh token",
      prepare: () => mocks.decrypt.mockResolvedValueOnce(null),
    },
    {
      name: "undecryptable refresh token",
      prepare: () =>
        mocks.decrypt.mockRejectedValueOnce(new Error("old encryption key")),
    },
    {
      name: "provider revoke failure",
      prepare: () =>
        mocks.revoke.mockRejectedValueOnce(new Error("Google unavailable")),
    },
  ])("still revokes locally on $name", async ({ prepare }) => {
    prepare();

    const response = await DELETE(new Request("https://app.test"), params);

    expect(response.status).toBe(200);
    expect(mocks.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "Revoked",
          accessTokenEnc: null,
          refreshTokenEnc: null,
        }),
      })
    );
  });

  it("does not report success if the local revocation boundary fails", async () => {
    mocks.updateMany.mockRejectedValueOnce(new Error("database unavailable"));

    const response = await DELETE(new Request("https://app.test"), params);

    expect(response.status).toBe(500);
    expect(mocks.revoke).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toEqual({
      error: "Failed to disconnect Gmail",
    });
  });
});
