/**
 * Finish Gmail consent. This callback requires the same active owner/admin
 * session, signed org+user state, nonce cookie, and PKCE verifier that initiated
 * the flow. The Google OpenID subject is stored as the immutable mailbox owner.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import {
  exchangeGmailCode,
  identifyGmailGrant,
  isGmailConfigured,
  saveGmailGrant,
} from "@/lib/gmail/client";
import {
  markGmailWatchSetupFailed,
  startGmailWatch,
} from "@/lib/gmail/watch";
import {
  gmailRedirectUri,
  oauthValueMatches,
  verifyGmailState,
} from "@/lib/gmail/oauth-state";
import {
  GMAIL_NONCE_COOKIE,
  GMAIL_VERIFIER_COOKIE,
} from "@/lib/gmail/oauth-cookies";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function finish(request: NextRequest, status: string): NextResponse {
  const base = (process.env.APP_URL ?? new URL(request.url).origin).replace(/\/$/, "");
  const response = NextResponse.redirect(`${base}/emails?gmail=${status}`, 302);
  for (const name of [GMAIL_NONCE_COOKIE, GMAIL_VERIFIER_COOKIE]) {
    response.cookies.set(name, "", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/api/gmail",
      maxAge: 0,
    });
  }
  return response;
}

export async function GET(request: NextRequest) {
  if (!isGmailConfigured()) return finish(request, "not_configured");

  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return finish(request, "unauthorized");

  const params = request.nextUrl.searchParams;
  if (params.get("error")) return finish(request, "cancelled");

  const state = verifyGmailState(params.get("state"));
  const code = params.get("code");
  const nonce = request.cookies.get(GMAIL_NONCE_COOKIE)?.value;
  const verifier = request.cookies.get(GMAIL_VERIFIER_COOKIE)?.value;
  if (
    !state ||
    !code ||
    !verifier ||
    state.orgId !== org.orgId ||
    state.userId !== org.userId ||
    !oauthValueMatches(nonce, state.nonce)
  ) {
    return finish(request, "invalid_state");
  }

  try {
    const tokens = await exchangeGmailCode(code, gmailRedirectUri(), verifier);
    const identity = await identifyGmailGrant(tokens.access_token);
    const grant = await saveGmailGrant({
      orgId: org.orgId,
      userId: org.userId,
      identity,
      tokens,
    });
    try {
      await startGmailWatch(
        org.orgId,
        grant.connectionId,
        grant.tokenVersion
      );
    } catch (error) {
      await markGmailWatchSetupFailed(
        org.orgId,
        grant.connectionId,
        grant.tokenVersion
      );
      throw error;
    }
    return finish(request, "connected");
  } catch (error) {
    if (isUniqueViolation(error)) return finish(request, "already_connected");
    captureError(error, {
      scope: "api.gmail.callback",
      extra: { orgId: org.orgId, userId: org.userId },
    });
    return finish(request, "error");
  }
}
