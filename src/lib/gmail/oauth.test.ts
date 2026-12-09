import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchWithTimeout: vi.fn(),
}));

vi.mock("@/lib/fetch-timeout", () => ({
  fetchWithTimeout: mocks.fetchWithTimeout,
}));

import {
  buildGmailAuthorizeUrl,
  exchangeGmailCode,
  identifyGmailGrant,
  isGmailConfigured,
  tokenExpiresAt,
} from "@/lib/gmail/oauth";

const ENV_KEYS = [
  "GMAIL_OAUTH_CLIENT_ID",
  "GMAIL_OAUTH_CLIENT_SECRET",
  "GMAIL_TOKEN_ENCRYPTION_KEY",
  "GMAIL_PUBSUB_TOPIC",
  "GMAIL_PUBSUB_SUBSCRIPTION",
  "GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL",
  "APP_URL",
  "BETTER_AUTH_URL",
] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  process.env.GMAIL_OAUTH_CLIENT_ID = "gmail-client";
  process.env.GMAIL_OAUTH_CLIENT_SECRET = "gmail-secret";
  process.env.GMAIL_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString(
    "base64"
  );
  process.env.GMAIL_PUBSUB_TOPIC =
    "projects/test-project/topics/gmail-updates";
  process.env.GMAIL_PUBSUB_SUBSCRIPTION =
    "projects/test-project/subscriptions/gmail-updates-push";
  process.env.GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL =
    "gmail-push@test-project.iam.gserviceaccount.com";
  process.env.APP_URL = "https://app.test";
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("Gmail OAuth", () => {
  it("requires all dedicated configuration and builds a least-privilege PKCE URL", () => {
    expect(isGmailConfigured()).toBe(true);
    delete process.env.GMAIL_OAUTH_CLIENT_SECRET;
    expect(isGmailConfigured()).toBe(false);
    process.env.GMAIL_OAUTH_CLIENT_SECRET = "gmail-secret";
    delete process.env.GMAIL_PUBSUB_SUBSCRIPTION;
    expect(isGmailConfigured()).toBe(false);
    process.env.GMAIL_PUBSUB_SUBSCRIPTION =
      "projects/test-project/subscriptions/gmail-updates-push";
    delete process.env.APP_URL;
    process.env.BETTER_AUTH_URL = "https://auth.test";
    expect(isGmailConfigured()).toBe(false);
    process.env.APP_URL = "https://app.test";
    process.env.GMAIL_TOKEN_ENCRYPTION_KEY = Buffer.alloc(31).toString(
      "base64"
    );
    expect(isGmailConfigured()).toBe(false);
    process.env.GMAIL_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32).toString(
      "base64"
    );

    const url = new URL(
      buildGmailAuthorizeUrl({
        redirectUri: "https://app.test/api/gmail/callback",
        state: "signed-state",
        codeChallenge: "pkce-challenge",
      })
    );
    expect(url.origin + url.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth"
    );
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent select_account");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")?.split(" ")).toEqual([
      "openid",
      "email",
      "https://www.googleapis.com/auth/gmail.modify",
    ]);
  });

  it("accepts only a verified OpenID identity matching the Gmail profile", async () => {
    mocks.fetchWithTimeout
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            sub: "google-sub",
            email: "MAILBOX@Test.Example",
            email_verified: true,
          })
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            emailAddress: "mailbox@test.example",
            historyId: "history-1",
          })
        )
      );
    await expect(identifyGmailGrant("access-token")).resolves.toEqual({
      googleAccountId: "google-sub",
      emailAddress: "mailbox@test.example",
      historyId: "history-1",
    });

    mocks.fetchWithTimeout
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            sub: "google-sub",
            email: "attacker@test.example",
            email_verified: true,
          })
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            emailAddress: "mailbox@test.example",
            historyId: "history-1",
          })
        )
      );
    await expect(identifyGmailGrant("access-token")).rejects.toMatchObject({
      code: "google_error",
    });
  });

  it("validates OAuth token responses and subtracts the expiry safety skew", async () => {
    mocks.fetchWithTimeout.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access_token: "access",
          expires_in: 3600,
          refresh_token: "refresh",
          token_type: "Bearer",
        })
      )
    );
    await expect(
      exchangeGmailCode(
        "code",
        "https://app.test/api/gmail/callback",
        "verifier"
      )
    ).resolves.toMatchObject({
      access_token: "access",
      refresh_token: "refresh",
    });
    expect(tokenExpiresAt(120, 1_000).getTime()).toBe(61_000);

    mocks.fetchWithTimeout.mockResolvedValueOnce(
      new Response(JSON.stringify({ access_token: "missing-fields" }))
    );
    await expect(
      exchangeGmailCode(
        "code",
        "https://app.test/api/gmail/callback",
        "verifier"
      )
    ).rejects.toMatchObject({ code: "google_error" });
  });
});
