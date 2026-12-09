/**
 * QBO OAuth — step 1 (connect). A signed-in owner/admin hits this; we build the
 * Intuit consent URL and 302 there. The `state` carries the caller's orgId
 * HMAC-signed with BETTER_AUTH_SECRET so the callback can trust which tenant to
 * attach the returned tokens to (and reject a tampered/forged orgId).
 *
 * DORMANT-SAFE: if QBO_CLIENT_ID/SECRET aren't set, isQboConfigured() is false
 * and we 503 "QBO not configured" — nothing is initiated.
 *
 * Auth: owner/admin only (requireRole), matching the disconnect gate and the
 * settings tab that surfaces this. Binding QBO tokens is an org-config write —
 * a lower-privileged member should not be able to attach or overwrite an org's
 * QuickBooks connection any more than they can sever it. The callback binds
 * tokens to the caller's own HMAC-signed orgId, so this is never cross-tenant;
 * the gate is about role symmetry with disconnect, not tenancy.
 */
import { NextResponse } from "next/server";
import { QBO_NONCE_COOKIE } from "@/lib/qbo/oauth-cookies";
import { requireRole } from "@/lib/require-role";
import { isQboConfigured, buildAuthorizeUrl } from "@/lib/qbo/client";
import {
  signState,
  generateNonce,
  qboRedirectUri,
  QBO_STATE_TTL_MS,
} from "@/lib/qbo/oauth-state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!isQboConfigured()) {
    return NextResponse.json({ error: "QBO not configured" }, { status: 503 });
  }

  const session = await requireRole(["owner", "admin"]);
  if (session instanceof NextResponse) return session;

  // Bind this flow to the initiator (audit #23): the SAME random nonce goes into
  // the signed state AND into an HttpOnly cookie the browser will present at the
  // callback. A captured/replayed state alone (no cookie) then fails.
  const nonce = generateNonce();
  const redirectUri = qboRedirectUri();
  const state = signState(session.orgId, nonce);
  const authorizeUrl = buildAuthorizeUrl(redirectUri, state);

  const res = NextResponse.redirect(authorizeUrl, 302);
  res.cookies.set(QBO_NONCE_COOKIE, nonce, {
    httpOnly: true,
    // Secure in prod; a plain-HTTP local/dev deployment would otherwise never
    // receive the cookie back and every connect would fail.
    secure: process.env.NODE_ENV === "production",
    // Lax (NOT Strict) is REQUIRED: the cookie must survive the top-level
    // cross-site navigation from Intuit back to our callback. A Strict cookie is
    // dropped on that inbound navigation and the callback would reject a valid flow.
    sameSite: "lax",
    path: "/api/qbo",
    maxAge: Math.floor(QBO_STATE_TTL_MS / 1000),
  });
  return res;
}
