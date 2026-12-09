import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  updateMany: vi.fn(),
  fetchWithTimeout: vi.fn(),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: async (_orgId: string, run: (tx: {
    gmailConnection: typeof mocks;
  }) => unknown) => run({ gmailConnection: mocks }),
}));
vi.mock("@/lib/fetch-timeout", () => ({ fetchWithTimeout: mocks.fetchWithTimeout }));
vi.mock("@/lib/gmail/token-crypto", () => ({
  decryptGmailToken: () => "cached-access",
  encryptGmailToken: vi.fn(),
}));

import { gmailFetch } from "./client";

const tokenlessRow = () => ({
  id: "conn-a", orgId: "org-a", googleAccountId: "google-a",
  emailAddress: "fixture@jkx.test", status: "Active", tokenVersion: 7,
  accessTokenEnc: null, refreshTokenEnc: null, accessTokenExpiresAt: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of [
    "GMAIL_OAUTH_CLIENT_ID", "GMAIL_OAUTH_CLIENT_SECRET", "GMAIL_PUBSUB_TOPIC",
    "GMAIL_PUBSUB_SUBSCRIPTION", "GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL", "APP_URL",
  ]) vi.stubEnv(key, "test-only");
  vi.stubEnv("GMAIL_TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 9).toString("base64"));
  mocks.findFirst.mockResolvedValue(tokenlessRow());
  mocks.updateMany.mockResolvedValue({ count: 1 });
});
afterEach(() => vi.unstubAllEnvs());

describe("Gmail connections without a refresh grant", () => {
  it("marks the connection as needing reauthentication before refusing the request", async () => {
    await expect(gmailFetch("org-a", "conn-a", "/profile"))
      .rejects.toMatchObject({ code: "reauth_required" });

    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        id: "conn-a", orgId: "org-a", tokenVersion: 7,
        status: "Active", refreshTokenEnc: null,
      },
      data: {
        status: "ReauthRequired", lastErrorCode: "oauth_refresh_token_missing",
        lastErrorAt: expect.any(Date),
      },
    });
    expect(mocks.fetchWithTimeout).not.toHaveBeenCalled();
  });

  it("does not overwrite a concurrent reconnect when the conditional update loses", async () => {
    mocks.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(gmailFetch("org-a", "conn-a", "/profile"))
      .rejects.toMatchObject({ code: "reauth_required" });
    expect(mocks.updateMany).toHaveBeenCalledOnce();
    expect(mocks.updateMany.mock.calls[0][0].where).toMatchObject({
      tokenVersion: 7, status: "Active", refreshTokenEnc: null,
    });
    expect(mocks.fetchWithTimeout).not.toHaveBeenCalled();
  });

  it("preserves a usable cached access token until it actually needs refreshing", async () => {
    mocks.findFirst.mockResolvedValueOnce({
      ...tokenlessRow(), accessTokenEnc: "access-envelope",
      accessTokenExpiresAt: new Date(Date.now() + 120_000),
    });
    mocks.fetchWithTimeout.mockResolvedValueOnce(new Response('{"historyId":"123"}'));

    await expect(gmailFetch("org-a", "conn-a", "/profile"))
      .resolves.toEqual({ historyId: "123" });
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.fetchWithTimeout).toHaveBeenCalledOnce();
  });
});
