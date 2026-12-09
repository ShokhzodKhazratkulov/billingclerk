import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  exchangeCode: vi.fn(),
  identifyGrant: vi.fn(),
  configured: vi.fn(),
  saveGrant: vi.fn(),
  startWatch: vi.fn(),
  markWatchFailed: vi.fn(),
  verifyState: vi.fn(),
  valueMatches: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({
  requireRole: mocks.requireRole,
}));
vi.mock("@/lib/gmail/client", () => ({
  buildGmailAuthorizeUrl: vi.fn(),
  exchangeGmailCode: mocks.exchangeCode,
  identifyGmailGrant: mocks.identifyGrant,
  isGmailConfigured: mocks.configured,
  saveGmailGrant: mocks.saveGrant,
}));
vi.mock("@/lib/gmail/watch", () => ({
  markGmailWatchSetupFailed: mocks.markWatchFailed,
  startGmailWatch: mocks.startWatch,
}));
vi.mock("@/lib/gmail/oauth-state", () => ({
  GMAIL_OAUTH_TTL_MS: 600_000,
  gmailRedirectUri: () => "https://app.test/api/gmail/callback",
  oauthValueMatches: mocks.valueMatches,
  pkceChallenge: vi.fn(),
  randomOAuthValue: vi.fn(),
  signGmailState: vi.fn(),
  verifyGmailState: mocks.verifyState,
}));
vi.mock("@/lib/prisma-errors", () => ({
  isUniqueViolation: () => false,
}));
vi.mock("@/lib/observe", () => ({
  captureError: mocks.captureError,
}));

import { NextRequest } from "next/server";
import { GET } from "./route";

const savedAppUrl = process.env.APP_URL;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.APP_URL = "https://app.test";
  mocks.configured.mockReturnValue(true);
  mocks.requireRole.mockResolvedValue({
    orgId: "org-a",
    userId: "user-a",
    role: "admin",
  });
  mocks.verifyState.mockReturnValue({
    orgId: "org-a",
    userId: "user-a",
    nonce: "nonce-a",
  });
  mocks.valueMatches.mockReturnValue(true);
  mocks.exchangeCode.mockResolvedValue({
    access_token: "access-token",
    refresh_token: "refresh-token",
    expires_in: 3_600,
    token_type: "Bearer",
  });
  mocks.identifyGrant.mockResolvedValue({
    googleAccountId: "google-sub",
    emailAddress: "mailbox@test.example",
    historyId: "history-baseline",
  });
  mocks.saveGrant.mockResolvedValue({
    connectionId: "conn-a",
    tokenVersion: 7,
  });
  mocks.startWatch.mockResolvedValue({
    historyId: "history-watch",
    expiresAt: new Date("2026-07-25T00:00:00Z"),
  });
  mocks.markWatchFailed.mockResolvedValue(undefined);
});

afterEach(() => {
  if (savedAppUrl === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = savedAppUrl;
});

const request = () =>
  new NextRequest(
    "https://app.test/api/gmail/callback?code=code-a&state=signed-state",
    {
      headers: {
        cookie:
          "gmail_oauth_nonce=nonce-a; gmail_oauth_verifier=verifier-a",
      },
    }
  );

describe("GET /api/gmail/callback", () => {
  it("starts the mailbox watch after persisting the OAuth grant", async () => {
    const response = await GET(request());

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://app.test/emails?gmail=connected"
    );
    expect(mocks.saveGrant).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "org-a", userId: "user-a" })
    );
    expect(mocks.startWatch).toHaveBeenCalledWith("org-a", "conn-a", 7);
    expect(mocks.saveGrant.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.startWatch.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER
    );
  });

  it("does not report a connected mailbox when initial watch setup fails", async () => {
    mocks.startWatch.mockRejectedValueOnce(new Error("topic rejected"));

    const response = await GET(request());

    expect(response.headers.get("location")).toBe(
      "https://app.test/emails?gmail=error"
    );
    expect(mocks.markWatchFailed).toHaveBeenCalledWith("org-a", "conn-a", 7);
    expect(mocks.startWatch.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.markWatchFailed.mock.invocationCallOrder[0] ??
        Number.MAX_SAFE_INTEGER
    );
    expect(mocks.captureError).toHaveBeenCalledWith(expect.any(Error), {
      scope: "api.gmail.callback",
      extra: { orgId: "org-a", userId: "user-a" },
    });
  });
});
