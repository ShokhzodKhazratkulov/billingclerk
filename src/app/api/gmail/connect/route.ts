/**
 * Start the dedicated Gmail mailbox-consent flow.
 *
 * Gmail is an org-shared operational integration, so only owner/admin may bind
 * a mailbox. State binds org+user, an HttpOnly nonce binds the browser, and PKCE
 * binds the returned code to this exact initiation.
 */
import { NextResponse } from "next/server";
import { GMAIL_NONCE_COOKIE, GMAIL_VERIFIER_COOKIE } from "@/lib/gmail/oauth-cookies";
import { requireRole } from "@/lib/require-role";
import {
  buildGmailAuthorizeUrl,
  isGmailConfigured,
} from "@/lib/gmail/client";
import {
  GMAIL_OAUTH_TTL_MS,
  gmailRedirectUri,
  pkceChallenge,
  randomOAuthValue,
  signGmailState,
} from "@/lib/gmail/oauth-state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";


const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/api/gmail",
  maxAge: Math.floor(GMAIL_OAUTH_TTL_MS / 1000),
};

export async function GET() {
  if (!isGmailConfigured()) {
    return NextResponse.json(
      { error: "Gmail integration is not configured" },
      { status: 503 }
    );
  }
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  const nonce = randomOAuthValue(24);
  const verifier = randomOAuthValue(48);
  const state = signGmailState(org.orgId, org.userId, nonce);
  const url = buildGmailAuthorizeUrl({
    redirectUri: gmailRedirectUri(),
    state,
    codeChallenge: pkceChallenge(verifier),
  });

  const response = NextResponse.redirect(url, 302);
  response.cookies.set(GMAIL_NONCE_COOKIE, nonce, cookieOptions);
  response.cookies.set(GMAIL_VERIFIER_COOKIE, verifier, cookieOptions);
  return response;
}
