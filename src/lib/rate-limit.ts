/**
 * Rate limiting for abuse-exposed routes (Upstash Redis sliding window).
 *
 * Scope: this protects SPEND and CAPACITY (AI parsing on /api/upload, report
 * scans on /api/reports/run) — it is NOT an auth boundary. That drives two
 * deliberate choices:
 *
 * 1. FAIL-OPEN. If Upstash env vars are missing or Redis errors, requests are
 *    allowed and the failure is logged. An outage in the rate limiter must
 *    never take down invoicing/dispatch. (Auth failing open would be a bug;
 *    a limiter failing open is availability.)
 * 2. Keys identify the authenticated resource owner, not an unauthenticated
 *    IP. Most session routes use orgId; MCP uses McpGrant.id so one runaway
 *    connector token cannot consume another token's budget.
 *
 * Config: UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN (Vercel env).
 * Until they exist the limiter is dormant — same pattern as Sentry's DSN.
 */
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { NextResponse } from "next/server";
import { captureError } from "@/lib/observe";

export type RateLimitKind =
  | "upload"
  | "reportRun"
  | "search"
  | "inspect"
  | "inspectRead"
  | "tma"
  | "gmailAi"
  | "gmailSync"
  | "gmailSend"
  | "tripRoute"
  | "operationsMessage"
  | "mcp";

/** requests per window (sliding). upload is strict — every call costs AI money;
 *  reportRun is moderate — a 5k-row scan per call, heavy but bounded; search is
 *  generous — it backs a keystroke-debounced palette (one query per ~200ms pause),
 *  so the ceiling only exists to cap a scripted-abuse burst, not real typing.
 *  inspect protects the PUBLIC eBOL capture surface MUTATIONS (/api/inspect/*
 *  saves/uploads/sign) — no session exists there, so the key is the resolved
 *  TOKEN's row id, not an orgId. 60/min, not 30: 30 was sized against the
 *  30-photo cap alone, but this one bucket also carries every damage-mark
 *  post, field save, sign, AND the retries a paced native offline-outbox
 *  drain adds on top of a flaky connection — a real capture session can
 *  legitimately clear 30 mutations/min without any abuse involved. 60 still
 *  caps scripted hammering of one leaked link.
 *  inspectRead is the READ budget for GET /api/inspect/photo (thumbnails): a
 *  single capture flow legitimately fetches ~30 thumbnails, which would drain
 *  the 30/min mutation budget and rate-limit its own saves — so reads get their
 *  own generous 120/min bucket (still capped for scripted abuse of a leaked link).
 *  tma protects the Driver Mini App API surface (/api/tma/*): the routes ARE
 *  authenticated (initData → TelegramUser), so this is spend/abuse capacity, NOT
 *  the auth boundary. It's checked AFTER auth and keyed on the caller's
 *  telegramId, so 60/min covers a driver actively opening loads + checking in +
 *  running inspections while capping a compromised/scripted account's hammering.
 *  mcp protects the connector surface at 60/min and is keyed by McpGrant.id
 *  (per-token, not per-org). tripRoute bounds paid Mapbox Directions/Matrix
 *  calls while leaving normal Trip reads on their existing budget.
 *  operationsMessage bounds the WEB office send (POST /api/operations/inbox),
 *  keyed per-org: every accepted message fans out an Expo push to a driver's
 *  devices, so the cost of a scripted burst is paid on someone's phone. 30/min
 *  is far above a dispatcher typing and far below a loop. The NATIVE outbox
 *  route is deliberately NOT on this bucket — a phone coming back online drains
 *  a backlog in one burst, and throttling that would strand a driver's queued
 *  messages behind a limiter built for a different threat. */
const POLICY: Record<RateLimitKind, { requests: number; window: "60 s" }> = {
  upload: { requests: 10, window: "60 s" },
  reportRun: { requests: 30, window: "60 s" },
  search: { requests: 60, window: "60 s" },
  inspect: { requests: 60, window: "60 s" },
  inspectRead: { requests: 120, window: "60 s" },
  tma: { requests: 60, window: "60 s" },
  gmailAi: { requests: 30, window: "60 s" },
  gmailSync: { requests: 6, window: "60 s" },
  gmailSend: { requests: 30, window: "60 s" },
  tripRoute: { requests: 60, window: "60 s" },
  operationsMessage: { requests: 30, window: "60 s" },
  mcp: { requests: 60, window: "60 s" },
};

/** Read-only policy lookup keeps named bucket contracts unit-testable. */
export function rateLimitPolicy(kind: RateLimitKind): Readonly<(typeof POLICY)[RateLimitKind]> {
  return POLICY[kind];
}

export type RateLimitResult = { ok: true } | { ok: false; retryAfterSeconds: number };

/** Accept BOTH env spellings: UPSTASH_REDIS_REST_* (direct Upstash account)
 *  and KV_REST_API_* (what the Vercel-marketplace "Upstash for Redis" resource
 *  injects). Same REST API behind both. */
function redisCreds(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  return url && token ? { url, token } : null;
}

export function isRateLimitConfigured(): boolean {
  return redisCreds() !== null;
}

/** Pure mapping from an Upstash limit() outcome to our result — kept separate
 *  from I/O so the clamp/ceil behavior is unit-testable. */
export function evaluateLimit(r: { success: boolean; reset: number }, nowMs: number): RateLimitResult {
  if (r.success) return { ok: true };
  // reset is an epoch-ms timestamp of when the window frees up. Never tell the
  // client "retry in 0s" — clamp to 1.
  return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((r.reset - nowMs) / 1000)) };
}

// One limiter per kind, created lazily so import cost is zero when unconfigured.
const limiters = new Map<RateLimitKind, Ratelimit>();
let warnedUnconfigured = false;

function getLimiter(kind: RateLimitKind): Ratelimit {
  let limiter = limiters.get(kind);
  if (!limiter) {
    const creds = redisCreds();
    if (!creds) throw new Error("[rate-limit] getLimiter called while unconfigured");
    const policy = rateLimitPolicy(kind);
    limiter = new Ratelimit({
      redis: new Redis(creds),
      limiter: Ratelimit.slidingWindow(policy.requests, policy.window),
      prefix: `rl:${kind}`,
    });
    limiters.set(kind, limiter);
  }
  return limiter;
}

/**
 * Check (and consume) `cost` units against the kind's sliding window.
 * `key` is the caller identifier — the caller's orgId for most session-backed
 * kinds, McpGrant.id for `mcp`, or the resolved InspectionToken row id for the
 * public `inspect` kind.
 */
export async function checkRateLimit(
  kind: RateLimitKind,
  key: string,
  cost = 1
): Promise<RateLimitResult> {
  if (!Number.isSafeInteger(cost) || cost < 1) {
    throw new RangeError("Rate-limit cost must be a positive safe integer.");
  }
  if (!isRateLimitConfigured()) {
    if (!warnedUnconfigured && process.env.VERCEL_ENV === "production") {
      warnedUnconfigured = true;
      console.warn("[rate-limit] UPSTASH_REDIS_REST_URL/_TOKEN not set — rate limiting is OFF in production.");
    }
    return { ok: true };
  }
  try {
    const r = await getLimiter(kind).limit(key, { rate: cost });
    return evaluateLimit(r, Date.now());
  } catch (e) {
    // Redis outage → allow (see fail-open rationale above), but never silently.
    captureError(e, { scope: "rate-limit.check", extra: { kind } });
    return { ok: true };
  }
}

/** The one 429 shape: generic body (no internals), Retry-After per RFC 9110. */
export function rateLimitedResponse(r: { retryAfterSeconds: number }): NextResponse {
  return NextResponse.json(
    { error: "Too many requests. Please wait a moment and try again." },
    { status: 429, headers: { "Retry-After": String(r.retryAfterSeconds) } }
  );
}
