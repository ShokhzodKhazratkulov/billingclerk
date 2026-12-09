import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  gmailRedirectUri,
  oauthValueMatches,
  pkceChallenge,
  randomOAuthValue,
  signGmailState,
  verifyGmailState,
} from "@/lib/gmail/oauth-state";

const ENV_KEYS = ["BETTER_AUTH_SECRET", "APP_URL", "BETTER_AUTH_URL"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  process.env.BETTER_AUTH_SECRET = "gmail-oauth-unit-secret";
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("Gmail OAuth state", () => {
  it("round-trips the initiating org, user, and browser nonce", () => {
    const state = signGmailState("org-a", "user-a", "nonce-a");
    expect(verifyGmailState(state)).toEqual({
      orgId: "org-a",
      userId: "user-a",
      nonce: "nonce-a",
    });
  });

  it("rejects expiry, payload tampering, signature tampering, and oversized input", () => {
    expect(
      verifyGmailState(signGmailState("org-a", "user-a", "nonce-a", -1_000))
    ).toBeNull();

    const state = signGmailState("org-a", "user-a", "nonce-a");
    const dot = state.lastIndexOf(".");
    const forgedPayload = Buffer.from(
      JSON.stringify({
        orgId: "org-b",
        userId: "user-a",
        nonce: "nonce-a",
        exp: Date.now() + 60_000,
      })
    ).toString("base64url");
    expect(verifyGmailState(`${forgedPayload}${state.slice(dot)}`)).toBeNull();

    const signature = state.slice(dot + 1);
    const flipped = (signature[0] === "A" ? "B" : "A") + signature.slice(1);
    expect(verifyGmailState(`${state.slice(0, dot)}.${flipped}`)).toBeNull();
    expect(verifyGmailState("x".repeat(4_097))).toBeNull();
  });

  it("binds the callback to the exact nonce and creates a PKCE S256 challenge", () => {
    const nonce = randomOAuthValue();
    expect(oauthValueMatches(nonce, nonce)).toBe(true);
    expect(oauthValueMatches(`${nonce}x`, nonce)).toBe(false);
    expect(oauthValueMatches(undefined, nonce)).toBe(false);
    expect(pkceChallenge("verifier")).toBe(
      "iMnq5o6zALKXGivsnlom_0F5_WYda32GHkxlV7mq7hQ"
    );
  });
});

describe("gmailRedirectUri", () => {
  it("normalizes the canonical APP_URL", () => {
    process.env.APP_URL = "https://billing.example/";
    expect(gmailRedirectUri()).toBe(
      "https://billing.example/api/gmail/callback"
    );
  });

  it("does not substitute Better Auth's potentially different origin", () => {
    process.env.BETTER_AUTH_URL = "https://auth.example";
    expect(() => gmailRedirectUri()).toThrow("APP_URL is required");
  });
});
