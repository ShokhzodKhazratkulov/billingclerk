/**
 * QuickBooks Online (QBO) API client — Tier-3 #15 invoice sync.
 *
 * DORMANT-SAFE: nothing here runs unless QBO_CLIENT_ID + QBO_CLIENT_SECRET are
 * set in the environment (the Intuit Developer *app* OAuth credentials, shared
 * across all tenants). With those absent, isQboConfigured() returns false and
 * every caller (connect route, sync cron) short-circuits — the app behaves
 * exactly as before, mirroring how Sentry stays dormant without SENTRY_DSN.
 *
 * Per-ORG state (each tenant's access/refresh tokens + their QBO realmId) lives
 * in the OrgConfig table, never in env. We talk to the QBO REST API directly
 * with fetch — no SDK dependency.
 *
 * Money note: this layer is transport-only. The CENTS→DOLLARS boundary is
 * enforced one level up, in invoice-sync.ts; nothing here touches amounts.
 */
import prisma from "@/lib/db";
import { getOrgConfig, setOrgConfigMany } from "@/lib/org-config";
import { withOrg } from "@/lib/with-org";
import { fetchWithTimeout } from "@/lib/fetch-timeout";

// Hard deadline on every Intuit round-trip. A hung QBO endpoint must fail the
// sync loudly (cron marks Error, retries next run) — not pin a serverless
// invocation until the platform kills it.
const QBO_TIMEOUT_MS = 20_000;

// OrgConfig keys holding each tenant's QBO connection (all secrets).
export const QBO_KEYS = {
  accessToken: "qbo_access_token",
  refreshToken: "qbo_refresh_token",
  realmId: "qbo_realm_id",
  expiresAt: "qbo_token_expires_at", // ms-epoch string
} as const;

// Intuit OAuth2 endpoints are the same for sandbox and production; only the
// accounting API base URL differs by environment.
const OAUTH_AUTHORIZE_URL = "https://appcenter.intuit.com/connect/oauth2";
const OAUTH_TOKEN_URL = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
const QBO_SCOPE = "com.intuit.quickbooks.accounting";
// Minor version pins the Accounting API response shape so upgrades don't surprise us.
const QBO_MINOR_VERSION = "73";

/**
 * The single gate. True only when both app-level OAuth credentials are present.
 * Every entry point checks this first and no-ops when false.
 */
export function isQboConfigured(): boolean {
  return Boolean(process.env.QBO_CLIENT_ID && process.env.QBO_CLIENT_SECRET);
}

/** "sandbox" (default) or "production" — selects the accounting API base URL. */
export function qboEnvironment(): "sandbox" | "production" {
  return process.env.QBO_ENVIRONMENT === "production" ? "production" : "sandbox";
}

/** Accounting API base URL for the active environment. */
export function qboApiBase(): string {
  return qboEnvironment() === "production"
    ? "https://quickbooks.api.intuit.com"
    : "https://sandbox-quickbooks.api.intuit.com";
}

export { OAUTH_AUTHORIZE_URL, OAUTH_TOKEN_URL, QBO_SCOPE };

/** Base64 `client_id:client_secret` for the token endpoint's Basic auth. */
function basicAuthHeader(): string {
  const id = process.env.QBO_CLIENT_ID ?? "";
  const secret = process.env.QBO_CLIENT_SECRET ?? "";
  return "Basic " + Buffer.from(`${id}:${secret}`).toString("base64");
}

/** True if this org has completed the QBO OAuth connect flow (has a realmId). */
export async function isOrgConnected(orgId: string): Promise<boolean> {
  return Boolean(await getOrgConfig(orgId, QBO_KEYS.realmId));
}

/**
 * Which org (if any) has already bound this QBO realmId (audit #40). Two
 * BillingClerk orgs connecting the SAME QuickBooks company would both push
 * DocNumbers into one realm and collide; the callback uses this to reject a
 * realmId already claimed by a DIFFERENT org.
 *
 * RLS-correct cross-tenant scan (mirrors the sync-qbo cron): OrgConfig is
 * RLS-governed, so a bare `prisma.orgConfig.findFirst` under the prod rls_app
 * role (NOBYPASSRLS, no GUC set) matches ZERO rows and could NEVER see another
 * org's realmId — the claim check would always pass and the guard would be
 * inert. So we enumerate orgs from the NON-governed Organization table, then read
 * each org's realmId row inside that org's own withOrg tx (GUC set), returning
 * the first org whose stored realmId equals this one. `realmId` is a concrete
 * string equality (no nullable `{ not }` footgun); the caller compares the
 * returned orgId to the connecting org in JS. Returns null when unclaimed.
 *
 * Cost note: this runs only on the human-initiated OAuth callback (rare), and
 * short-circuits on the first match, so the per-org txn loop is acceptable here.
 */
export async function realmIdOwner(realmId: string): Promise<string | null> {
  const orgs = await prisma.organization.findMany({ select: { id: true } });
  for (const { id: orgId } of orgs) {
    const row = await withOrg(orgId, (tx) =>
      tx.orgConfig.findUnique({
        where: { orgId_key: { orgId, key: QBO_KEYS.realmId } },
        select: { value: true },
      })
    );
    if (row?.value === realmId) return orgId;
  }
  return null;
}

/** Build the Intuit consent URL the user is redirected to in /api/qbo/connect. */
export function buildAuthorizeUrl(redirectUri: string, state: string): string {
  const params = new URLSearchParams({
    client_id: process.env.QBO_CLIENT_ID ?? "",
    scope: QBO_SCOPE,
    redirect_uri: redirectUri,
    response_type: "code",
    state,
  });
  return `${OAUTH_AUTHORIZE_URL}?${params.toString()}`;
}

interface QboTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number; // seconds until access token expiry
  token_type: string;
  // x_refresh_token_expires_in also present but we don't persist it
}

/** Persisted ms-epoch expiry: 60s early so an in-flight request never uses a
 *  token about to die. Pure, exported for unit test. */
export function computeExpiresAt(expiresInSeconds: number, nowMs: number): number {
  return nowMs + Math.max(0, expiresInSeconds - 60) * 1000;
}

/** Persist a token response UNCONDITIONALLY in one tx (audit #20) — the OAuth
 *  connect/callback path, where overwriting whatever was stored is correct. */
async function storeTokensFresh(
  orgId: string,
  tokens: QboTokenResponse,
  realmId?: string
): Promise<void> {
  const expiresAt = computeExpiresAt(tokens.expires_in, Date.now());
  // Both token writers must touch rows in the same order (matches storeTokensCas:
  // refresh→access→expiry) so racing them can't deadlock in PG on lock-order.
  await setOrgConfigMany(orgId, [
    { key: QBO_KEYS.refreshToken, value: tokens.refresh_token },
    { key: QBO_KEYS.accessToken, value: tokens.access_token },
    { key: QBO_KEYS.expiresAt, value: String(expiresAt) },
    ...(realmId ? [{ key: QBO_KEYS.realmId, value: realmId }] : []),
  ]);
}

/**
 * CAS-store a REFRESH result (audit #10 + #20). Intuit rotates the refresh
 * token on every refresh and (in the strict model) invalidates the previous
 * one — so when two refreshes race, only the pair from the refresh that
 * consumed the CURRENTLY-STORED token may be persisted; a blind last-writer-
 * wins could overwrite the live pair with one whose refresh token Intuit has
 * already killed, permanently breaking the org's connection.
 *
 * The rotation is a conditional updateMany (stored refresh token must still
 * equal the one this refresh consumed); all three rows commit in ONE tx.
 * Returns false when the guard misses — a concurrent refresh won; the caller
 * adopts the winner's stored tokens instead of clobbering them.
 */
async function storeTokensCas(
  orgId: string,
  tokens: QboTokenResponse,
  prevRefreshToken: string
): Promise<boolean> {
  const expiresAt = computeExpiresAt(tokens.expires_in, Date.now());
  return withOrg(orgId, async (tx) => {
    const rotated = await tx.orgConfig.updateMany({
      where: { orgId, key: QBO_KEYS.refreshToken, value: prevRefreshToken },
      data: { value: tokens.refresh_token, isSecret: true },
    });
    if (rotated.count === 0) return false; // lost the rotation race
    for (const [key, value] of [
      [QBO_KEYS.accessToken, tokens.access_token],
      [QBO_KEYS.expiresAt, String(expiresAt)],
    ] as const) {
      await tx.orgConfig.upsert({
        where: { orgId_key: { orgId, key } },
        update: { value, isSecret: true },
        create: { orgId, key, value, isSecret: true },
      });
    }
    return true;
  });
}

/**
 * Exchange an authorization code for tokens (OAuth callback). Stores the tokens
 * + realmId on the org. Used by /api/qbo/callback.
 */
export async function exchangeCodeForTokens(
  orgId: string,
  code: string,
  redirectUri: string,
  realmId: string
): Promise<void> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
  });
  const res = await fetchWithTimeout(OAUTH_TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: basicAuthHeader(),
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: body.toString(),
    timeoutMs: QBO_TIMEOUT_MS,
  });
  if (!res.ok) {
    throw new Error(`QBO token exchange failed (${res.status}): ${await res.text()}`);
  }
  const tokens = (await res.json()) as QboTokenResponse;
  await storeTokensFresh(orgId, tokens, realmId);
}

/** Refresh-endpoint error that keeps the HTTP status — the 400 branch of the
 *  race recovery below needs to distinguish "token already rotated" from
 *  transport/5xx failures. */
class QboRefreshHttpError extends Error {
  constructor(public readonly status: number, body: string) {
    super(`QBO token refresh failed (${status}): ${body}`);
    this.name = "QboRefreshHttpError";
  }
}

/** One raw refresh round-trip to Intuit. Throws QboRefreshHttpError on non-2xx. */
async function requestRefresh(refreshToken: string): Promise<QboTokenResponse> {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
  const res = await fetchWithTimeout(OAUTH_TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: basicAuthHeader(),
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: body.toString(),
    timeoutMs: QBO_TIMEOUT_MS,
  });
  if (!res.ok) {
    throw new QboRefreshHttpError(res.status, await res.text());
  }
  return (await res.json()) as QboTokenResponse;
}

/**
 * The org's stored token rows + freshness, read as ONE snapshot (read-side of
 * audit #20). A single findMany inside ONE withOrg tx = one statement = one
 * consistent snapshot: three separate getOrgConfig calls were three separate
 * txns, so a concurrent store landing between them could yield a mixed pair
 * (old accessToken + new expiresAt → a dead token trusted as fresh). Freshness
 * semantics are unchanged: Boolean(accessToken) && Date.now() < parseInt(expiresAt).
 */
async function readTokenRows(orgId: string): Promise<{
  accessToken: string | null;
  refreshToken: string | null;
  fresh: boolean;
}> {
  const rows = await withOrg(orgId, (tx) =>
    tx.orgConfig.findMany({
      where: {
        orgId,
        key: { in: [QBO_KEYS.accessToken, QBO_KEYS.refreshToken, QBO_KEYS.expiresAt] },
      },
    })
  );
  const byKey = new Map(rows.map((r) => [r.key, r.value]));
  const accessToken = byKey.get(QBO_KEYS.accessToken) ?? null;
  const refreshToken = byKey.get(QBO_KEYS.refreshToken) ?? null;
  const expiresAtRaw = byKey.get(QBO_KEYS.expiresAt);
  const expiresAt = expiresAtRaw ? parseInt(expiresAtRaw, 10) : 0;
  return {
    accessToken,
    refreshToken,
    fresh: Boolean(accessToken) && Date.now() < expiresAt,
  };
}

/**
 * AUDIT #10 — refresh serialization. Intuit rotates the refresh token on every
 * refresh; two overlapping refreshes with the same stored token could each get
 * a different new pair, and a blind last-writer-wins store could persist the
 * pair whose refresh token Intuit already invalidated — permanently breaking
 * the org's connection until manual re-consent.
 *
 * Why NOT the audit's pg_advisory_xact_lock: org-config.ts's contract (and the
 * withOrg 15s budget) forbids holding a tx open across the Intuit fetch — an
 * advisory xact lock would pin a pooled connection over a 20s-deadline network
 * call. Equivalent protection in three cheaper layers instead:
 *  1. Concurrent callers WITHIN ONE function instance: per-org single-flight —
 *     they coalesce onto one in-flight refresh promise. This is a module-level
 *     Map, so it only spans one warm serverless invocation (e.g. a single
 *     request pushing several invoices in a loop, or Fluid Compute reusing an
 *     instance across requests). On Vercel each route handler is a SEPARATE
 *     serverless function, so this Map is NOT shared between the sync-qbo cron
 *     and the invoices route — those CROSS-function/instance races are covered
 *     by layers 2-3, not by this layer.
 *  2. CROSS-INSTANCE races: the CAS store (storeTokensCas) — only the refresh
 *     that consumed the currently-stored token may persist; the loser ADOPTS
 *     the winner's stored pair rather than clobbering it.
 *  3. A refresh 400 whose stored token has meanwhile CHANGED (the other
 *     instance already rotated it) retries ONCE with the newly-stored token.
 */
const refreshInFlight = new Map<string, Promise<string>>();

async function doRefresh(orgId: string): Promise<string> {
  // Double-check inside the flight: a refresh that landed between the caller's
  // read and this one (either instance) may have already produced a fresh token.
  const rows = await readTokenRows(orgId);
  if (!rows.refreshToken) throw new Error(`QBO not connected for org ${orgId}`);
  if (rows.fresh) return rows.accessToken!;

  let used = rows.refreshToken;
  let tokens: QboTokenResponse;
  try {
    tokens = await requestRefresh(used);
  } catch (e) {
    // 400 usually means "this refresh token is dead". If another writer rotated
    // it since our read, retry ONCE with theirs; anything else propagates.
    if (e instanceof QboRefreshHttpError && e.status === 400) {
      const current = await getOrgConfig(orgId, QBO_KEYS.refreshToken);
      if (current && current !== used) {
        used = current;
        tokens = await requestRefresh(used);
      } else {
        throw e;
      }
    } else {
      throw e;
    }
  }

  if (await storeTokensCas(orgId, tokens, used)) return tokens.access_token;

  // Lost the rotation race AFTER a successful Intuit call. Adopt the winner's
  // stored pair; if theirs is somehow already stale, our unstored access token
  // is still valid at Intuit for this request (~1h) — use it, persist nothing.
  const after = await readTokenRows(orgId);
  if (after.fresh) return after.accessToken!;
  return tokens.access_token;
}

/**
 * Return a usable access token for the org, refreshing it first if expired.
 * Throws if the org isn't connected (no refresh token) — callers in the sync
 * cron skip unconnected orgs before reaching here.
 */
export async function getValidAccessToken(orgId: string): Promise<string> {
  const rows = await readTokenRows(orgId);
  if (!rows.refreshToken) throw new Error(`QBO not connected for org ${orgId}`);
  if (rows.fresh) return rows.accessToken!;

  // Expired or missing access token → refresh, single-flight per org.
  const inflight = refreshInFlight.get(orgId);
  if (inflight) return inflight;
  const flight = doRefresh(orgId).finally(() => refreshInFlight.delete(orgId));
  refreshInFlight.set(orgId, flight);
  return flight;
}

/**
 * Authenticated call to the QBO Accounting API for an org. Injects the Bearer
 * token + the org's realmId into the path, and JSON headers. `path` is the
 * portion after `/v3/company/{realmId}` (e.g. `/invoice` or
 * `/query?query=...`). Returns parsed JSON; throws on non-2xx.
 */
export async function qboFetch<T = unknown>(
  orgId: string,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const realmId = await getOrgConfig(orgId, QBO_KEYS.realmId);
  if (!realmId) throw new Error(`QBO realmId missing for org ${orgId}`);
  const token = await getValidAccessToken(orgId);

  const sep = path.includes("?") ? "&" : "?";
  const url = `${qboApiBase()}/v3/company/${realmId}${path}${sep}minorversion=${QBO_MINOR_VERSION}`;

  const res = await fetchWithTimeout(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
    timeoutMs: QBO_TIMEOUT_MS,
  });
  if (!res.ok) {
    throw new Error(`QBO API ${init.method ?? "GET"} ${path} failed (${res.status}): ${await res.text()}`);
  }
  return (await res.json()) as T;
}
