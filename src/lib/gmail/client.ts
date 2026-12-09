/**
 * Gmail OAuth + authenticated REST transport. SERVER-ONLY: decrypts org-scoped
 * credentials and talks to Google; clients consume only DTOs from gmail/types.
 */
import "server-only";
import { withOrg } from "@/lib/with-org";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import {
  decryptGmailToken,
  encryptGmailToken,
} from "@/lib/gmail/token-crypto";
import { GmailConnectionError } from "@/lib/gmail/client-error";
import {
  GMAIL_API_BASE,
  GMAIL_OAUTH_SCOPES,
  GMAIL_REQUEST_TIMEOUT_MS as REQUEST_TIMEOUT_MS,
  type GoogleTokenResponse,
  requestGmailTokenRefresh as requestTokenRefresh,
  requireGmailConfigured as requireConfigured,
  tokenExpiresAt,
} from "@/lib/gmail/oauth";
import {
  GMAIL_CONNECTION_STATUSES,
  type GmailConnectionStatus,
} from "@/lib/gmail/types";
import {
  assertGmailRetryDelayFits,
  beforeGmailRequestDeadline,
  gmailRequestTimeoutMs,
} from "@/lib/gmail/request-deadline";

export {
  buildGmailAuthorizeUrl,
  exchangeGmailCode,
  GMAIL_OAUTH_SCOPES,
  identifyGmailGrant,
  isGmailConfigured,
  revokeGoogleToken,
  tokenExpiresAt,
} from "@/lib/gmail/oauth";
export { GmailConnectionError } from "@/lib/gmail/client-error";
export type {
  GmailConnectionErrorContext,
  GmailRequestStage,
} from "@/lib/gmail/client-error";

export interface SavedGmailGrant {
  connectionId: string;
  tokenVersion: number;
}

interface ConnectingGmailWatchResponse {
  historyId?: unknown;
  expiration?: unknown;
}

export interface ConnectingGmailWatchResult {
  response: ConnectingGmailWatchResponse;
  storedHistoryId: string | null;
}

interface StoredConnection {
  id: string;
  orgId: string;
  googleAccountId: string;
  emailAddress: string;
  accessTokenEnc: string | null;
  refreshTokenEnc: string | null;
  accessTokenExpiresAt: Date | null;
  tokenVersion: number;
  status: GmailConnectionStatus;
}

export async function saveGmailGrant(args: {
  orgId: string;
  userId: string;
  identity: {
    googleAccountId: string;
    emailAddress: string;
    historyId: string;
  };
  tokens: GoogleTokenResponse;
}): Promise<SavedGmailGrant> {
  const accessContext = `${args.orgId}:${args.identity.googleAccountId}:access`;
  const refreshContext = `${args.orgId}:${args.identity.googleAccountId}:refresh`;
  const accessTokenEnc = encryptGmailToken(args.tokens.access_token, accessContext);
  const expiresAt = tokenExpiresAt(args.tokens.expires_in);

  return withOrg(args.orgId, async (tx) => {
    const existing = await tx.gmailConnection.findFirst({
      where: {
        orgId: args.orgId,
        googleAccountId: args.identity.googleAccountId,
      },
      select: { id: true, refreshTokenEnc: true, historyId: true },
    });
    const refreshTokenEnc = args.tokens.refresh_token
      ? encryptGmailToken(args.tokens.refresh_token, refreshContext)
      : existing?.refreshTokenEnc ?? null;
    if (!refreshTokenEnc) {
      throw new GmailConnectionError(
        "Google did not return offline access. Reconnect and approve mailbox access.",
        "reauth_required"
      );
    }

    if (existing) {
      const updated = await tx.gmailConnection.update({
        where: { id: existing.id },
        data: {
          emailAddress: args.identity.emailAddress,
          accessTokenEnc,
          refreshTokenEnc,
          accessTokenExpiresAt: expiresAt,
          tokenVersion: { increment: 1 },
          scopes: args.tokens.scope ?? GMAIL_OAUTH_SCOPES.join(" "),
          connectedByUserId: args.userId,
          status: GMAIL_CONNECTION_STATUSES.CONNECTING,
          watchExpiresAt: null,
          // Re-consent must not jump the Pub/Sub history cursor past changes
          // that the push processor has not committed yet.
          historyId: existing.historyId ?? args.identity.historyId,
          lastErrorCode: null,
          lastErrorAt: null,
        },
        select: { id: true, tokenVersion: true },
      });
      return {
        connectionId: updated.id,
        tokenVersion: updated.tokenVersion,
      };
    }

    const created = await tx.gmailConnection.create({
      data: {
        orgId: args.orgId,
        googleAccountId: args.identity.googleAccountId,
        emailAddress: args.identity.emailAddress,
        accessTokenEnc,
        refreshTokenEnc,
        accessTokenExpiresAt: expiresAt,
        scopes: args.tokens.scope ?? GMAIL_OAUTH_SCOPES.join(" "),
        connectedByUserId: args.userId,
        status: GMAIL_CONNECTION_STATUSES.CONNECTING,
        historyId: args.identity.historyId,
      },
      select: { id: true, tokenVersion: true },
    });
    return {
      connectionId: created.id,
      tokenVersion: created.tokenVersion,
    };
  });
}

/** A users.watch-only transport for the exact fresh Connecting generation. */
export async function requestConnectingGmailWatch(
  orgId: string,
  connectionId: string,
  tokenVersion: number
): Promise<ConnectingGmailWatchResult> {
  requireConfigured();
  const row = await withOrg(orgId, (tx) =>
    tx.gmailConnection.findFirst({
      where: {
        id: connectionId,
        orgId,
        status: GMAIL_CONNECTION_STATUSES.CONNECTING,
        tokenVersion,
      },
      select: {
        googleAccountId: true,
        accessTokenEnc: true,
        accessTokenExpiresAt: true,
        historyId: true,
      },
    })
  );
  if (
    !row?.accessTokenEnc ||
    !row.accessTokenExpiresAt ||
    row.accessTokenExpiresAt.getTime() <= Date.now()
  ) {
    throw new GmailConnectionError(
      "Connecting Gmail grant is unavailable or expired",
      "not_connected"
    );
  }

  const accessToken = decryptGmailToken(
    row.accessTokenEnc,
    `${orgId}:${row.googleAccountId}:access`
  );
  const response = await fetchWithTimeout(`${GMAIL_API_BASE}/watch`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      topicName: process.env.GMAIL_PUBSUB_TOPIC,
      labelIds: ["INBOX"],
      labelFilterBehavior: "include",
    }),
    timeoutMs: REQUEST_TIMEOUT_MS,
  });
  if (!response.ok) {
    throw new GmailConnectionError(
      `Gmail watch setup failed (${response.status})`,
      response.status === 401 ? "reauth_required" : "google_error"
    );
  }
  return {
    response: (await response.json()) as ConnectingGmailWatchResponse,
    storedHistoryId: row.historyId,
  };
}

async function readConnection(
  orgId: string,
  connectionId: string
): Promise<StoredConnection> {
  const row = await withOrg(orgId, (tx) =>
    tx.gmailConnection.findFirst({
      where: { id: connectionId, orgId },
      select: {
        id: true,
        orgId: true,
        googleAccountId: true,
        emailAddress: true,
        accessTokenEnc: true,
        refreshTokenEnc: true,
        accessTokenExpiresAt: true,
        tokenVersion: true,
        status: true,
      },
    })
  );
  if (!row) {
    throw new GmailConnectionError("Gmail connection not found", "not_connected");
  }
  if (row.status !== GMAIL_CONNECTION_STATUSES.ACTIVE) {
    throw new GmailConnectionError(
      row.status === GMAIL_CONNECTION_STATUSES.REAUTH_REQUIRED
        ? "Gmail needs to be reconnected"
        : "Gmail connection is inactive",
      "reauth_required"
    );
  }
  return { ...row, status: GMAIL_CONNECTION_STATUSES.ACTIVE };
}

const refreshInFlight = new Map<string, Promise<string>>();
const GMAIL_READ_RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
const GMAIL_READ_MAX_RETRIES = 2;
const GMAIL_READ_RETRY_BASE_MS = 1_000;
const GMAIL_READ_RETRY_JITTER_MS = 250;

function isIdempotentGmailRead(init: RequestInit): boolean {
  const method = (init.method ?? "GET").toUpperCase();
  return method === "GET" || method === "HEAD";
}

function gmailReadRetryDelayMs(retryIndex: number): number {
  const exponential = GMAIL_READ_RETRY_BASE_MS * 2 ** retryIndex;
  const jitter = Math.floor(Math.random() * GMAIL_READ_RETRY_JITTER_MS);
  return exponential + jitter;
}

async function waitForGmailReadRetry(retryIndex: number): Promise<void> {
  const delayMs = gmailReadRetryDelayMs(retryIndex);
  assertGmailRetryDelayFits(delayMs);
  await new Promise<void>((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

function isRetryableGmailReadTransportError(error: unknown): boolean {
  return (
    error instanceof GmailConnectionError &&
    error.code === "google_error" &&
    error.requestStage === "dispatch"
  );
}

async function refreshAccessToken(
  orgId: string,
  connectionId: string,
  force: boolean
): Promise<string> {
  const row = await readConnection(orgId, connectionId);
  if (
    !force &&
    row.accessTokenEnc &&
    row.accessTokenExpiresAt &&
    row.accessTokenExpiresAt.getTime() > Date.now()
  ) {
    return decryptGmailToken(
      row.accessTokenEnc,
      `${orgId}:${row.googleAccountId}:access`
    );
  }
  if (!row.refreshTokenEnc) {
    // A missing grant cannot recover through repeated cron attempts. Fence
    // against a concurrent reconnect before moving it out of Active.
    await withOrg(orgId, (tx) => tx.gmailConnection.updateMany({
      where: {
        id: connectionId, orgId, tokenVersion: row.tokenVersion,
        status: GMAIL_CONNECTION_STATUSES.ACTIVE, refreshTokenEnc: null,
      },
      data: {
        status: GMAIL_CONNECTION_STATUSES.REAUTH_REQUIRED,
        lastErrorCode: "oauth_refresh_token_missing",
        lastErrorAt: new Date(),
      },
    }));
    throw new GmailConnectionError("Gmail needs to be reconnected", "reauth_required");
  }

  let tokens: GoogleTokenResponse;
  try {
    tokens = await requestTokenRefresh(
      decryptGmailToken(
        row.refreshTokenEnc,
        `${orgId}:${row.googleAccountId}:refresh`
      )
    );
  } catch (error) {
    if (
      error instanceof GmailConnectionError &&
      error.code === "reauth_required"
    ) {
      await withOrg(orgId, (tx) =>
        tx.gmailConnection.updateMany({
          where: { id: connectionId, orgId, tokenVersion: row.tokenVersion },
          data: {
            status: GMAIL_CONNECTION_STATUSES.REAUTH_REQUIRED,
            lastErrorCode: "oauth_invalid_grant",
            lastErrorAt: new Date(),
          },
        })
      );
    }
    throw error;
  }

  const nextAccess = encryptGmailToken(
    tokens.access_token,
    `${orgId}:${row.googleAccountId}:access`
  );
  const nextRefresh = tokens.refresh_token
    ? encryptGmailToken(
        tokens.refresh_token,
        `${orgId}:${row.googleAccountId}:refresh`
      )
    : row.refreshTokenEnc;
  const won = await withOrg(orgId, (tx) =>
    tx.gmailConnection.updateMany({
      where: { id: connectionId, orgId, tokenVersion: row.tokenVersion },
      data: {
        accessTokenEnc: nextAccess,
        refreshTokenEnc: nextRefresh,
        accessTokenExpiresAt: tokenExpiresAt(tokens.expires_in),
        tokenVersion: { increment: 1 },
        status: GMAIL_CONNECTION_STATUSES.ACTIVE,
        // Error ownership is flow-specific. A successful token refresh must
        // not erase watch, classification, or expired-history Review health.
        // Those flows clear only their own codes after their own recovery.
      },
    })
  );
  if (won.count === 1) return tokens.access_token;

  // A concurrent instance won the CAS. Adopt its fresh token rather than
  // clobbering it with this response.
  const winner = await readConnection(orgId, connectionId);
  if (winner.accessTokenEnc) {
    return decryptGmailToken(
      winner.accessTokenEnc,
      `${orgId}:${winner.googleAccountId}:access`
    );
  }
  return tokens.access_token;
}

async function validAccessToken(
  orgId: string,
  connectionId: string,
  force = false
): Promise<string> {
  requireConfigured();
  const key = `${orgId}:${connectionId}:${force ? "force" : "normal"}`;
  const current = refreshInFlight.get(key);
  if (current) return current;
  const flight = refreshAccessToken(orgId, connectionId, force).finally(() =>
    refreshInFlight.delete(key)
  );
  refreshInFlight.set(key, flight);
  return flight;
}

/**
 * Lift GOOGLE'S OWN machine-readable reason out of an error response body
 * (`error.errors[0].reason`, falling back to `error.status`).
 *
 * WHY THIS EXISTS: `requestStage: "response"` + an HTTP status proves only that
 * something on the path answered. Any proxy in front of googleapis.com can
 * synthesise a 429 AFTER Gmail already accepted an irreversible send, so a
 * caller that wants to say "Gmail itself refused this, nothing was queued" needs
 * a fact that only Gmail could have written. This is that fact.
 *
 * BEST EFFORT AND NEVER THROWS: a missing/duplicate/unparseable body yields
 * null, and every consumer must treat null as "unproven" — the conservative
 * direction. The body is otherwise unused on this path, so reading it costs
 * nothing and cannot consume a stream another branch needs.
 */
async function readGoogleErrorReason(
  response: Response,
  signal: AbortSignal
): Promise<string | null> {
  try {
    const raw = await responseBodyBeforeAbort(response, signal, () => response.text());
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    const error = (parsed as { error?: unknown } | null)?.error;
    if (!error || typeof error !== "object") return null;
    const detail = (error as { errors?: unknown }).errors;
    if (Array.isArray(detail)) {
      const reason = (detail[0] as { reason?: unknown } | undefined)?.reason;
      if (typeof reason === "string" && reason) return reason;
    }
    const status = (error as { status?: unknown }).status;
    return typeof status === "string" && status ? status : null;
  } catch {
    return null;
  }
}

interface GmailResponseFlight {
  response: Response;
  signal: AbortSignal;
}

/** Consume a Gmail response before the SAME deadline that covered connect and
 * headers. Native fetch resolves at headers; without this listener a trickling
 * JSON body can pin the 300-second push invocation indefinitely. */
function responseBodyBeforeAbort<T>(
  response: Response,
  signal: AbortSignal,
  read: () => Promise<T>
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new Error("Gmail response timed out"));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      void response.body?.cancel().catch(() => undefined);
      reject(signal.reason ?? new Error("Gmail response timed out"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    read().then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

async function discardResponse(flight: GmailResponseFlight): Promise<void> {
  await flight.response.body?.cancel().catch(() => undefined);
}

export async function gmailFetch<T>(
  orgId: string,
  connectionId: string,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  if (!path.startsWith("/")) throw new Error("Gmail API path must start with /");

  const execute = async (forceRefresh: boolean): Promise<GmailResponseFlight> => {
    const token = await beforeGmailRequestDeadline(() =>
      validAccessToken(orgId, connectionId, forceRefresh)
    );
    const timeoutMs = gmailRequestTimeoutMs(REQUEST_TIMEOUT_MS);
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetchWithTimeout(`${GMAIL_API_BASE}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
          ...(init.headers ?? {}),
        },
        timeoutMs,
        signal,
      });
      return { response, signal };
    } catch (cause) {
      // Token acquisition happens before this boundary. Once fetch starts, a
      // transport failure cannot prove whether an irreversible Gmail send was
      // accepted, so preserve that post-dispatch stage for the send ledger.
      throw new GmailConnectionError(
        "Gmail API request failed before a response",
        "google_error",
        { requestStage: "dispatch", cause }
      );
    }
  };

  const executeWithTokenRefresh = async () => {
    let flight = await execute(false);
    if (flight.response.status === 401) {
      await discardResponse(flight);
      flight = await execute(true);
    }
    return flight;
  };

  const idempotentRead = isIdempotentGmailRead(init);
  let flight: GmailResponseFlight;
  for (let retryIndex = 0; ; retryIndex += 1) {
    try {
      flight = await executeWithTokenRefresh();
    } catch (error) {
      if (
        !idempotentRead ||
        retryIndex >= GMAIL_READ_MAX_RETRIES ||
        !isRetryableGmailReadTransportError(error)
      ) {
        throw error;
      }
      await waitForGmailReadRetry(retryIndex);
      continue;
    }
    if (
      !idempotentRead ||
      retryIndex >= GMAIL_READ_MAX_RETRIES ||
      !GMAIL_READ_RETRY_STATUSES.has(flight.response.status)
    ) {
      break;
    }
    await discardResponse(flight);
    await waitForGmailReadRetry(retryIndex);
  }
  const { response, signal } = flight;
  if (!response.ok) {
    throw new GmailConnectionError(
      `Gmail API request failed (${response.status})`,
      response.status === 401 ? "reauth_required" : "google_error",
      {
        providerHttpStatus: response.status,
        requestStage: "response",
        providerReason: await readGoogleErrorReason(response, signal),
      }
    );
  }
  if (response.status === 204) return undefined as T;
  try {
    return (await responseBodyBeforeAbort(response, signal, () => response.json())) as T;
  } catch (cause) {
    throw new GmailConnectionError(
      "Gmail API returned an invalid success response",
      "google_error",
      {
        providerHttpStatus: response.status,
        requestStage: "response_parse",
        cause,
      }
    );
  }
}

export async function decryptRefreshTokenForRevocation(
  orgId: string,
  connectionId: string
): Promise<string | null> {
  const row = await withOrg(orgId, (tx) =>
    tx.gmailConnection.findFirst({
      where: { id: connectionId, orgId },
      select: { refreshTokenEnc: true, googleAccountId: true },
    })
  );
  return row?.refreshTokenEnc
    ? decryptGmailToken(
        row.refreshTokenEnc,
        `${orgId}:${row.googleAccountId}:refresh`
      )
    : null;
}
