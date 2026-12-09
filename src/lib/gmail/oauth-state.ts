/**
 * Gmail OAuth state, nonce-cookie, and PKCE helpers.
 *
 * State binds the consent result to the initiating user AND org. The matching
 * HttpOnly nonce cookie proves the same browser finishes the flow; PKCE proves
 * a stolen authorization code is useless without the verifier cookie.
 */
import "server-only";
import crypto from "crypto";

export const GMAIL_OAUTH_TTL_MS = 10 * 60 * 1000;

interface GmailStatePayload {
  orgId: string;
  userId: string;
  nonce: string;
  exp: number;
}

function stateSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required for Gmail OAuth state");
  return secret;
}

function signature(payload: string): string {
  return crypto
    .createHmac("sha256", stateSecret())
    .update(`gmail-oauth:${payload}`)
    .digest("base64url");
}

export function randomOAuthValue(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function signGmailState(
  orgId: string,
  userId: string,
  nonce: string,
  ttlMs = GMAIL_OAUTH_TTL_MS
): string {
  const payload: GmailStatePayload = {
    orgId,
    userId,
    nonce,
    exp: Date.now() + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${encoded}.${signature(encoded)}`;
}

export function verifyGmailState(
  state: string | null
): Omit<GmailStatePayload, "exp"> | null {
  if (!state || state.length > 4_096) return null;
  const separator = state.lastIndexOf(".");
  if (separator <= 0) return null;
  const encoded = state.slice(0, separator);
  const supplied = Buffer.from(state.slice(separator + 1));
  const expected = Buffer.from(signature(encoded));
  if (
    supplied.length !== expected.length ||
    !crypto.timingSafeEqual(supplied, expected)
  ) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    );
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as GmailStatePayload).orgId !== "string" ||
      !(parsed as GmailStatePayload).orgId ||
      typeof (parsed as GmailStatePayload).userId !== "string" ||
      !(parsed as GmailStatePayload).userId ||
      typeof (parsed as GmailStatePayload).nonce !== "string" ||
      !(parsed as GmailStatePayload).nonce ||
      typeof (parsed as GmailStatePayload).exp !== "number" ||
      (parsed as GmailStatePayload).exp < Date.now()
    ) {
      return null;
    }
    const value = parsed as GmailStatePayload;
    return { orgId: value.orgId, userId: value.userId, nonce: value.nonce };
  } catch {
    return null;
  }
}

export function oauthValueMatches(
  left: string | undefined,
  right: string
): boolean {
  if (!left) return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function pkceChallenge(verifier: string): string {
  return crypto.createHash("sha256").update(verifier).digest("base64url");
}

export function gmailRedirectUri(): string {
  const base = (process.env.APP_URL ?? "").replace(/\/+$/, "");
  if (!base) throw new Error("APP_URL is required for Gmail OAuth");
  return `${base}/api/gmail/callback`;
}
