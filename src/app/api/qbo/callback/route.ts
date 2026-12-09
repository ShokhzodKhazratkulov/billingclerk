/**
 * QBO OAuth — step 2 (callback / redirect target). Intuit redirects the user
 * here with `code`, `realmId`, and our signed `state`. We verify state to
 * recover { orgId, nonce } (rejecting tamper AND expired states), require the
 * initiator's nonce cookie to match (CSRF / company-swap binding, audit #23),
 * reject a realmId already claimed by a DIFFERENT org (audit #40), then exchange
 * the code for tokens, store the tokens + realmId on that org, and bounce back to
 * /settings?qbo=connected.
 *
 * DORMANT-SAFE: 503 if QBO isn't configured (the consent flow could never have
 * started, but fail closed regardless).
 *
 * No requireOrgSession here: the redirect from Intuit doesn't carry our session
 * reliably. The trust anchors are the signed+time-bounded `state` PLUS the
 * HttpOnly nonce cookie the initiator was issued — together they prove which org
 * to attach AND that the finisher is the session that started the flow.
 */
import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { isQboConfigured, exchangeCodeForTokens, realmIdOwner } from "@/lib/qbo/client";
import { verifyState, qboRedirectUri } from "@/lib/qbo/oauth-state";
import { QBO_NONCE_COOKIE } from "@/lib/qbo/oauth-cookies";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function settingsRedirect(request: NextRequest, status: string): NextResponse {
  const base = process.env.APP_URL ?? new URL(request.url).origin;
  // Land on the API & Integrations tab (where the QBO card lives) — this is a
  // full page nav, so useUrlState hydrates the tab from ?tab= at mount.
  const res = NextResponse.redirect(
    `${base.replace(/\/$/, "")}/settings?tab=api&qbo=${status}`,
    302
  );
  // The nonce cookie is single-use: clear it on every terminal outcome so a
  // captured cookie+state pair can't be replayed after the flow completes/fails.
  res.cookies.set(QBO_NONCE_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/qbo",
    maxAge: 0,
  });
  return res;
}

/** Constant-time string compare that never throws on length mismatch. */
function nonceMatches(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export async function GET(request: NextRequest) {
  if (!isQboConfigured()) {
    return NextResponse.json({ error: "QBO not configured" }, { status: 503 });
  }

  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  const realmId = searchParams.get("realmId");
  const parsed = verifyState(searchParams.get("state"));

  if (!parsed || !code || !realmId) {
    return settingsRedirect(request, "error");
  }

  // CSRF / company-swap binding (audit #23): the finisher must present the
  // HttpOnly nonce cookie the initiator was issued, matching the nonce inside
  // the signed state. A replayed state without the matching cookie fails here.
  const cookieNonce = request.cookies.get(QBO_NONCE_COOKIE)?.value;
  if (!nonceMatches(cookieNonce, parsed.nonce)) {
    return settingsRedirect(request, "error");
  }

  try {
    // realmId claim guard (audit #40): a QuickBooks company (realmId) may be
    // bound to at most ONE BillingClerk org, so two orgs can't push colliding
    // DocNumbers into one realm. Same org re-connecting its OWN realmId is fine.
    const owner = await realmIdOwner(realmId);
    if (owner && owner !== parsed.orgId) {
      return settingsRedirect(request, "realm_taken");
    }

    await exchangeCodeForTokens(parsed.orgId, code, qboRedirectUri(), realmId);
    return settingsRedirect(request, "connected");
  } catch (e) {
    captureError(e, { scope: "qbo.callback", extra: { orgId: parsed.orgId } });
    return settingsRedirect(request, "error");
  }
}
