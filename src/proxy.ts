import { NextRequest, NextResponse } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import { PUBLIC_INFORMATION } from "@/brand/public-information";

/**
 * Next.js 16 network boundary (formerly `middleware.ts`, renamed to `proxy` in
 * v16 — the named export must be `proxy`, runtime is nodejs).
 *
 * This is a FAST gate based only on session-cookie presence — it does not
 * validate the session against the database (that happens per-route in
 * requireSession()). Its job is to keep unauthenticated traffic out of the app
 * shell and the API surface cheaply, failing CLOSED.
 *
 *   - Unauthenticated page navigation  -> redirect to /login
 *   - Unauthenticated /api/* request   -> 401 JSON
 *
 * The auth routes themselves (/api/auth/*) and /login are always allowed so a
 * user can actually sign in.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // The plugin's internal session lookup returns the full token row, including
  // refreshToken. Its generated authorization-server document also advertises
  // OIDC endpoints it does not implement. Block both before the broad /api/auth
  // allowlist. The generated protected-resource path remains public because
  // withMcpAuth points its 401 challenge there; the auth route sanitizes it.
  if (
    pathname === "/api/auth/mcp/get-session" ||
    pathname === "/api/auth/mcp/get-session/" ||
    pathname === "/api/auth/oauth2/consent" ||
    pathname === "/api/auth/oauth2/consent/" ||
    pathname === "/api/auth/.well-known/oauth-authorization-server" ||
    pathname === "/api/auth/.well-known/oauth-authorization-server/"
  ) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Always allow through:
  //  - the auth handshake and login page
  //  - the invite-acceptance landing (/accept-invite) and its token-validation
  //    API: an invitee has NO session yet — that's the whole point of accepting —
  //    so gating these on a session cookie would bounce every invited user to
  //    /login and the invite flow could never complete. The token IS the
  //    credential here (validated in the auth before-hook / validate route).
  //  - the Telegram webhook and the billing cron: these are machine-to-machine
  //    endpoints that authenticate with their OWN secrets (TELEGRAM_WEBHOOK_SECRET,
  //    CRON_JOB_KEY), not a user session cookie. Gating them on a session here
  //    would 401 every Telegram/cron request.
  //  - the exact Gmail Pub/Sub push endpoint: Google carries no user session;
  //    the route verifies Google's signed OIDC token, audience, service-account
  //    email, and exact subscription before accepting a notification. Keep this
  //    match exact so every user-facing /api/gmail/* route remains session-gated.
  //  - the eBOL public capture TRANSPORT (/api/inspect/* only — the page itself
  //    was retired at the S5 TMA pivot; capture now happens exclusively inside
  //    the Driver TMA, which mints its own token via /api/tma/inspections and
  //    drives these SAME /api/inspect/* routes). The 32-byte crypto-random
  //    token IS the credential (resolved and state-checked in every /api/inspect
  //    route, invite-flow precedent) — the TMA client is just another caller of
  //    this transport, same as the old public page was. The trailing "/" is
  //    load-bearing: the ORG-side "/api/inspections/…" (document/photo routes)
  //    would otherwise prefix-match and lose the session gate.
  //  - the Driver TMA (/tma page + /api/tma/* API): the Telegram Mini App has NO
  //    web session — its credential is the `x-telegram-init-data` header, which
  //    requireTma() validates (HMAC + freshness) on EVERY /api/tma call, and the
  //    page itself is a public shell that fetches nothing until its client injects
  //    that header. Matched EXACTLY as "/tma" or the "/tma/" subtree (NOT bare
  //    startsWith("/tma"), which would also let a hypothetical "/tmaX" through);
  //    "/api/tma/" carries the load-bearing trailing slash for the same reason
  //    the inspect prefixes do (no org-side "/api/tma…" sibling exists today, but
  //    the slash keeps it collision-proof if one is ever added).
  //  - the MCP transport and OAuth discovery documents: these requests carry
  //    no web session. /api/mcp authenticates its bearer token fail-closed via
  //    withMcpAuth; the exact well-known routes are public metadata by spec.
  //    Keep /api/mcp exact so future sibling routes retain the cookie boundary.
  if (
    pathname.startsWith("/api/auth") ||
    pathname === "/api/mcp" ||
    pathname === "/.well-known/oauth-authorization-server" ||
    pathname === "/.well-known/oauth-protected-resource" ||
    pathname.startsWith("/api/telegram") ||
    pathname === "/api/gmail/push" ||
    // Provider webhooks (e.g. /api/webhooks/resend-inbound) carry NO web session —
    // each route is its own auth gate (svix HMAC signature, fail-closed 503 when
    // its secret is unset), same trust model as /api/telegram's native secret
    // token. Trailing slash is load-bearing: a hypothetical "/api/webhooksX"
    // sibling must NOT prefix-match into the sessionless set.
    pathname.startsWith("/api/webhooks/") ||
    pathname.startsWith("/api/cron") ||
    pathname.startsWith("/api/inspect/") ||
    pathname === "/tma" ||
    pathname.startsWith("/tma/") ||
    pathname.startsWith("/api/tma/") ||
    pathname === "/api/invitations/validate" ||
    pathname === "/accept-invite" ||
    pathname === "/login" ||
    // OAuth reviewers and users must reach these documents without a session.
    // Exact paths only: future descendants and lookalikes remain protected.
    PUBLIC_INFORMATION.links.some(({ href }) => pathname === href)
  ) {
    return NextResponse.next();
  }

  const hasSession = getSessionCookie(request);
  if (hasSession) {
    if (pathname.startsWith("/api/")) return NextResponse.next();
    // Server page guards can discover an expired cookie after this fast gate.
    // Overwrite any caller value; forward only the actual same-origin target.
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-haulspan-return-to", pathname + request.nextUrl.search);
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  // No session cookie: block.
  if (pathname.startsWith("/api")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const loginUrl = new URL("/login", request.url);
  // Carry the intended destination so login returns the user there after
  // sign-in (login/page.tsx reads ?next= behind its open-redirect guard; the
  // client-side 401 path in request-json.ts sets the same param). Built from
  // request.nextUrl's own pathname+search, so it is same-origin by
  // construction. Skip for "/" — that's already login's default destination.
  const next = request.nextUrl.pathname + request.nextUrl.search;
  if (next !== "/") loginUrl.searchParams.set("next", next);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  // Run on everything except Next internals and static assets.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|svg|webp|ico)$).*)"],
};
