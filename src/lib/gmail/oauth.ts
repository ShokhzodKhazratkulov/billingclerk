/**
 * Gmail OAuth configuration and Google identity exchange. SERVER-ONLY: client
 * credentials and grant tokens must never cross into a browser bundle.
 */
import "server-only";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { GmailConnectionError } from "@/lib/gmail/client-error";

const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
export const GMAIL_API_BASE =
  "https://gmail.googleapis.com/gmail/v1/users/me";
export const GMAIL_REQUEST_TIMEOUT_MS = 20_000;
const EXPIRY_SKEW_MS = 60_000;

// gmail.modify already includes read, compose, send, and message-label changes.
// Requesting readonly/send/labels alongside it adds no capability and makes the
// consent screen noisier.
export const GMAIL_OAUTH_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.modify",
] as const;

export interface GoogleTokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
  token_type: string;
}

interface GoogleUserInfo {
  sub: string;
  email: string;
  email_verified?: boolean;
}

interface GmailProfile {
  emailAddress: string;
  historyId: string;
}

export function isGmailConfigured(): boolean {
  if (
    !process.env.GMAIL_OAUTH_CLIENT_ID ||
    !process.env.GMAIL_OAUTH_CLIENT_SECRET ||
    !process.env.GMAIL_TOKEN_ENCRYPTION_KEY ||
    !process.env.GMAIL_PUBSUB_TOPIC ||
    !process.env.GMAIL_PUBSUB_SUBSCRIPTION ||
    !process.env.GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL ||
    !process.env.APP_URL
  ) {
    return false;
  }
  try {
    return (
      Buffer.from(process.env.GMAIL_TOKEN_ENCRYPTION_KEY, "base64").length === 32
    );
  } catch {
    return false;
  }
}

export function requireGmailConfigured(): void {
  if (!isGmailConfigured()) {
    throw new GmailConnectionError(
      "Gmail integration is not configured",
      "not_configured"
    );
  }
}

export function buildGmailAuthorizeUrl(args: {
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  requireGmailConfigured();
  const params = new URLSearchParams({
    client_id: process.env.GMAIL_OAUTH_CLIENT_ID ?? "",
    redirect_uri: args.redirectUri,
    response_type: "code",
    scope: GMAIL_OAUTH_SCOPES.join(" "),
    access_type: "offline",
    // Account selection is explicit because one carrier may connect several
    // shared inboxes while already signed into a personal Google account.
    prompt: "consent select_account",
    include_granted_scopes: "true",
    state: args.state,
    code_challenge: args.codeChallenge,
    code_challenge_method: "S256",
  });
  return `${GOOGLE_AUTHORIZE_URL}?${params.toString()}`;
}

async function parseTokenResponse(
  response: Response
): Promise<GoogleTokenResponse> {
  if (!response.ok) {
    throw new GmailConnectionError(
      `Google OAuth token request failed (${response.status})`,
      response.status === 400 || response.status === 401
        ? "reauth_required"
        : "google_error"
    );
  }
  const value = (await response.json()) as Partial<GoogleTokenResponse>;
  if (
    typeof value.access_token !== "string" ||
    typeof value.expires_in !== "number" ||
    typeof value.token_type !== "string"
  ) {
    throw new GmailConnectionError(
      "Google OAuth returned an invalid token response",
      "google_error"
    );
  }
  return value as GoogleTokenResponse;
}

export async function exchangeGmailCode(
  code: string,
  redirectUri: string,
  codeVerifier: string
): Promise<GoogleTokenResponse> {
  requireGmailConfigured();
  const response = await fetchWithTimeout(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GMAIL_OAUTH_CLIENT_ID ?? "",
      client_secret: process.env.GMAIL_OAUTH_CLIENT_SECRET ?? "",
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    }).toString(),
    timeoutMs: GMAIL_REQUEST_TIMEOUT_MS,
  });
  return parseTokenResponse(response);
}

async function googleJson<T>(url: string, accessToken: string): Promise<T> {
  const response = await fetchWithTimeout(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
    timeoutMs: GMAIL_REQUEST_TIMEOUT_MS,
  });
  if (!response.ok) {
    throw new GmailConnectionError(
      `Google profile request failed (${response.status})`,
      response.status === 401 ? "reauth_required" : "google_error"
    );
  }
  return (await response.json()) as T;
}

export async function identifyGmailGrant(accessToken: string): Promise<{
  googleAccountId: string;
  emailAddress: string;
  historyId: string;
}> {
  const [identity, profile] = await Promise.all([
    googleJson<GoogleUserInfo>(GOOGLE_USERINFO_URL, accessToken),
    googleJson<GmailProfile>(`${GMAIL_API_BASE}/profile`, accessToken),
  ]);
  const identityEmail = identity.email?.trim().toLowerCase();
  const profileEmail = profile.emailAddress?.trim().toLowerCase();
  if (
    !identity.sub ||
    !identityEmail ||
    identity.email_verified === false ||
    identityEmail !== profileEmail ||
    !profile.historyId
  ) {
    throw new GmailConnectionError(
      "Google returned an unverified or inconsistent Gmail identity",
      "google_error"
    );
  }
  return {
    googleAccountId: identity.sub,
    emailAddress: profileEmail,
    historyId: profile.historyId,
  };
}

export function tokenExpiresAt(
  expiresInSeconds: number,
  now = Date.now()
): Date {
  return new Date(
    now + Math.max(0, expiresInSeconds * 1000 - EXPIRY_SKEW_MS)
  );
}

export async function requestGmailTokenRefresh(
  refreshToken: string
): Promise<GoogleTokenResponse> {
  const response = await fetchWithTimeout(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GMAIL_OAUTH_CLIENT_ID ?? "",
      client_secret: process.env.GMAIL_OAUTH_CLIENT_SECRET ?? "",
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }).toString(),
    timeoutMs: GMAIL_REQUEST_TIMEOUT_MS,
  });
  return parseTokenResponse(response);
}

export async function revokeGoogleToken(token: string): Promise<void> {
  await fetchWithTimeout("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }).toString(),
    timeoutMs: GMAIL_REQUEST_TIMEOUT_MS,
  }).catch(() => {
    // Best effort. Local credential deletion is the load-bearing disconnect.
  });
}
