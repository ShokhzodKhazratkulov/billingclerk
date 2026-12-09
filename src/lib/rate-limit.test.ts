/**
 * Rate limiting (Upstash sliding window) — unit tests.
 *
 * Covers the pure decision mapping (evaluateLimit), the fail-open fallback when
 * Upstash env vars are absent (rate limiting is spend protection, not auth —
 * a missing/broken Redis must never block business operations), and the 429
 * response contract (Retry-After header + generic body).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  evaluateLimit,
  checkRateLimit,
  rateLimitedResponse,
  isRateLimitConfigured,
  rateLimitPolicy,
} from "./rate-limit";

const ENV_KEYS = [
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "KV_REST_API_URL",
  "KV_REST_API_TOKEN",
] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("evaluateLimit", () => {
  it("passes through a successful limit check", () => {
    expect(evaluateLimit({ success: true, reset: 0 }, 1_000)).toEqual({ ok: true });
  });

  it("maps a denied check to retryAfterSeconds from the reset timestamp", () => {
    // reset 42.4s in the future → ceil to 43
    const r = evaluateLimit({ success: false, reset: 100_000 + 42_400 }, 100_000);
    expect(r).toEqual({ ok: false, retryAfterSeconds: 43 });
  });

  it("clamps retryAfterSeconds to at least 1 even if reset is in the past", () => {
    const r = evaluateLimit({ success: false, reset: 50_000 }, 100_000);
    expect(r).toEqual({ ok: false, retryAfterSeconds: 1 });
  });
});

describe("rateLimitPolicy", () => {
  it("pins MCP to 60 requests per 60 seconds", () => {
    expect(rateLimitPolicy("mcp")).toEqual({ requests: 60, window: "60 s" });
  });

  it("bounds paid Trip routing calls independently", () => {
    expect(rateLimitPolicy("tripRoute")).toEqual({ requests: 60, window: "60 s" });
  });

  it("bounds the WEB office message send at 30/min", () => {
    // Every accepted message fans out an Expo push to a driver's devices, so a
    // scripted burst is paid for on someone else's phone. Well above a
    // dispatcher typing, well below a loop. The NATIVE outbox route is
    // deliberately not on this bucket — see rate-limit.ts.
    expect(rateLimitPolicy("operationsMessage")).toEqual({
      requests: 30,
      window: "60 s",
    });
  });
});

describe("checkRateLimit fallback (Upstash not configured)", () => {
  it("reports unconfigured when env vars are absent", () => {
    expect(isRateLimitConfigured()).toBe(false);
  });

  it("allows the request (fail-open) when Upstash env is absent", async () => {
    const r = await checkRateLimit("upload", "org_test");
    expect(r).toEqual({ ok: true });
  });

  it.each([0, -1, 1.5, Number.NaN])(
    "refuses invalid weighted cost %s before touching the limiter",
    async (cost) => {
      await expect(checkRateLimit("tripRoute", "org_test", cost)).rejects.toThrow(
        "positive safe integer"
      );
    }
  );

  it("reports configured when both UPSTASH_ env vars are present", () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "test-token";
    expect(isRateLimitConfigured()).toBe(true);
  });

  it("reports configured via the Vercel-marketplace KV_REST_API_* spelling too", () => {
    process.env.KV_REST_API_URL = "https://example.kv.vercel-storage.com";
    process.env.KV_REST_API_TOKEN = "test-token";
    expect(isRateLimitConfigured()).toBe(true);
  });

  it("is NOT configured with a url from one spelling and a token from neither", () => {
    process.env.KV_REST_API_URL = "https://example.kv.vercel-storage.com";
    expect(isRateLimitConfigured()).toBe(false);
  });
});

describe("rateLimitedResponse", () => {
  it("returns 429 with Retry-After header and a generic message", async () => {
    const res = rateLimitedResponse({ retryAfterSeconds: 17 });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("17");
    const body = await res.json();
    expect(body.error).toMatch(/too many/i);
    // No internals leak: body has only the generic error string.
    expect(Object.keys(body)).toEqual(["error"]);
  });
});
