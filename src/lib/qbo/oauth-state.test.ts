/**
 * QBO OAuth state HMAC — unit tests.
 *
 * `state` carries our orgId + a TTL + a nonce through the Intuit consent
 * round-trip; a forgeable state would let an attacker bind their QBO company to
 * someone else's org, and a non-expiring one let a captured state replay forever
 * (audit #23). Covers the sign/verify round trip (now returning {orgId,nonce}),
 * the EXPIRY rejection, the nonce round-trip, every tamper/malform rejection path
 * (including the length-mismatch guard in front of timingSafeEqual), secret
 * sensitivity, orgIds that themselves contain dots (recovered via base64url-JSON,
 * not a naive split), and the redirect URI normalization.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { signState, verifyState, generateNonce, qboRedirectUri } from "./oauth-state";

const ENV_KEYS = ["BETTER_AUTH_SECRET", "APP_URL"] as const;
const saved: Record<string, string | undefined> = {};

const NONCE = "test-nonce-abc123";

beforeEach(() => {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  process.env.BETTER_AUTH_SECRET = "unit-test-secret-0000000000000000";
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("signState / verifyState", () => {
  it("round-trips a normal cuid-style orgId, returning {orgId, nonce}", () => {
    const state = signState("cmc1abc2def3ghi4jkl5mno6", NONCE);
    expect(verifyState(state)).toEqual({ orgId: "cmc1abc2def3ghi4jkl5mno6", nonce: NONCE });
  });

  it("round-trips the nonce it was signed with", () => {
    const nonce = generateNonce();
    const state = signState("org_default", nonce);
    expect(verifyState(state)?.nonce).toBe(nonce);
  });

  it("produces `<b64url payload>.<base64url sig>` (no padding, URL-safe)", () => {
    const state = signState("org_default", NONCE);
    const dot = state.lastIndexOf(".");
    // Both halves are base64url: no '+', '/', or '=' that would need URL escaping.
    expect(state.slice(0, dot)).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(state.slice(dot + 1)).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("round-trips an orgId that itself contains dots (b64-JSON, not naive split)", () => {
    const state = signState("org.with.dots", NONCE);
    expect(verifyState(state)).toEqual({ orgId: "org.with.dots", nonce: NONCE });
  });

  it("rejects an EXPIRED state (exp in the past → null)", () => {
    // ttl <= 0 signs a state whose exp is already in the past.
    const state = signState("victim-org", NONCE, -1000);
    expect(verifyState(state)).toBeNull();
  });

  it("accepts a fresh state within its TTL", () => {
    const state = signState("victim-org", NONCE, 60_000);
    expect(verifyState(state)).toEqual({ orgId: "victim-org", nonce: NONCE });
  });

  it("rejects a tampered payload (signature no longer matches)", () => {
    const state = signState("victim-org", NONCE);
    const sig = state.slice(state.lastIndexOf(".") + 1);
    // Forge a different payload but reuse the old signature.
    const forged = Buffer.from(
      JSON.stringify({ orgId: "attacker-org", exp: Date.now() + 60_000, nonce: NONCE })
    ).toString("base64url");
    expect(verifyState(`${forged}.${sig}`)).toBeNull();
  });

  it("rejects a tampered signature of the same length", () => {
    const state = signState("victim-org", NONCE);
    const dot = state.lastIndexOf(".");
    const sig = state.slice(dot + 1);
    // Flip one character without changing length — exercises timingSafeEqual, not the length guard.
    const flipped = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
    expect(flipped).toHaveLength(sig.length);
    expect(verifyState(`${state.slice(0, dot)}.${flipped}`)).toBeNull();
  });

  it("rejects a truncated signature (length-mismatch guard before timingSafeEqual)", () => {
    const state = signState("victim-org", NONCE);
    expect(verifyState(state.slice(0, -2))).toBeNull();
  });

  it("rejects null, empty, dotless, and leading-dot states", () => {
    expect(verifyState(null)).toBeNull();
    expect(verifyState("")).toBeNull();
    expect(verifyState("no-dot-here")).toBeNull();
    expect(verifyState(".sigonly")).toBeNull();
  });

  it("rejects a state signed under a different secret", () => {
    const state = signState("victim-org", NONCE);
    process.env.BETTER_AUTH_SECRET = "rotated-secret-1111111111111111";
    expect(verifyState(state)).toBeNull();
  });
});

describe("generateNonce", () => {
  it("produces a URL-safe base64url string and is unique per call", () => {
    const a = generateNonce();
    const b = generateNonce();
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(a).not.toBe(b);
  });
});

describe("qboRedirectUri", () => {
  it("appends the callback path to APP_URL", () => {
    process.env.APP_URL = "https://billing-clerk.vercel.app";
    expect(qboRedirectUri()).toBe("https://billing-clerk.vercel.app/api/qbo/callback");
  });

  it("normalizes a trailing slash so the URI exactly matches the Intuit registration", () => {
    process.env.APP_URL = "https://billing-clerk.vercel.app/";
    expect(qboRedirectUri()).toBe("https://billing-clerk.vercel.app/api/qbo/callback");
  });
});
