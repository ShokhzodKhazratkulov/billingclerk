/**
 * OAuth `state` signing + the redirect URI, shared by the QBO connect and
 * callback routes. The Intuit consent round-trip carries our orgId in `state`;
 * an attacker who could forge state could bind their QBO company to someone
 * else's org, so we HMAC-sign it with BETTER_AUTH_SECRET and verify on return.
 *
 * The signed payload is `{orgId, exp, nonce}` (audit #23): a short TTL makes a
 * captured state stop working after `exp`, and the nonce is ALSO issued to the
 * initiator in an HttpOnly cookie so the callback can require the finisher to be
 * the same session that started the flow (CSRF / company-swap binding). Without
 * both, the old constant HMAC-of-orgId was a non-expiring bearer value: a leaked
 * state let an attacker complete Intuit consent with THEIR OWN QuickBooks company
 * against a victim org and bind their realmId/tokens onto it.
 */
import crypto from "crypto";

/** Default state lifetime: long enough for a human to walk the Intuit consent
 *  screen, short enough that a captured state is useless soon after. */
export const QBO_STATE_TTL_MS = 10 * 60 * 1000;

interface StatePayload {
  orgId: string;
  exp: number; // ms-epoch expiry
  nonce: string;
}

/** Generate a random nonce (base64url) for a connect flow. The connect route
 *  puts the SAME nonce both in the signed state and in an HttpOnly cookie. */
export function generateNonce(): string {
  return crypto.randomBytes(16).toString("base64url");
}

function hmac(payload: string): string {
  const secret = process.env.BETTER_AUTH_SECRET ?? "";
  return crypto.createHmac("sha256", secret).update(payload).digest("base64url");
}

/**
 * `<b64url(JSON {orgId,exp,nonce})>.<base64url-hmac>` — tamper-evident and
 * time-bounded. The payload is base64url-encoded JSON so an orgId that itself
 * contains dots (the delimiter) is recovered unambiguously; we only ever split
 * on the LAST dot to peel off the signature.
 *
 * @param nonce  caller-provided (so it can also be stored in the cookie).
 * @param ttlMs  lifetime; a value <= 0 signs an already-expired state (tests).
 */
export function signState(
  orgId: string,
  nonce: string,
  ttlMs: number = QBO_STATE_TTL_MS
): string {
  const payload: StatePayload = { orgId, exp: Date.now() + ttlMs, nonce };
  const b64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${b64}.${hmac(b64)}`;
}

/**
 * Verify a returned state: recover { orgId, nonce } or null if the signature is
 * bad, the payload is malformed, or the state has EXPIRED. The expiry check is
 * the replay/TTL half of the #23 fix; the nonce is returned so the callback can
 * compare it against the initiator's cookie (the CSRF/company-swap half).
 */
export function verifyState(state: string | null): { orgId: string; nonce: string } | null {
  if (!state) return null;
  const dot = state.lastIndexOf(".");
  if (dot <= 0) return null;
  const b64 = state.slice(0, dot);
  const sig = state.slice(dot + 1);
  const expected = hmac(b64);
  // Length-guard first, then constant-time compare (timingSafeEqual throws on
  // unequal lengths and would otherwise leak length via timing).
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  let payload: StatePayload;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(b64, "base64url").toString("utf8"));
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as StatePayload).orgId !== "string" ||
      typeof (parsed as StatePayload).exp !== "number" ||
      typeof (parsed as StatePayload).nonce !== "string"
    ) {
      return null;
    }
    payload = parsed as StatePayload;
  } catch {
    return null;
  }

  if (payload.exp < Date.now()) return null; // expired — replay defense
  return { orgId: payload.orgId, nonce: payload.nonce };
}

/**
 * The OAuth redirect target registered in the Intuit Developer app. Built from
 * APP_URL (the deployment's base URL, e.g. https://haulspan.app).
 * MUST exactly match the "Redirect URI" configured in the Intuit app.
 */
export function qboRedirectUri(): string {
  const base = (process.env.APP_URL ?? "").replace(/\/$/, "");
  return `${base}/api/qbo/callback`;
}
