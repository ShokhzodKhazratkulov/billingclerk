import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  INVITE_TOKEN_COOKIE,
  provisionFromInviteToken,
} from "@/lib/auth";
import {
  ACTIVE_ORG_COOKIE,
  requireSession,
} from "@/lib/require-auth";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function privateResponse(body: unknown, status = 200) {
  const response = NextResponse.json(body, { status });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

/** Complete a token-bound invitation for a new or existing authenticated user. */
export async function POST() {
  const session = await requireSession();
  if (session instanceof NextResponse) return session;
  const token = (await cookies()).get(INVITE_TOKEN_COOKIE)?.value ?? "";
  if (!token) {
    return privateResponse({ error: "Invitation token is missing." }, 400);
  }

  try {
    const orgId = await provisionFromInviteToken(
      session.user.id,
      session.user.email,
      token
    );
    if (!orgId) {
      return privateResponse(
        { error: "This invitation is invalid, expired, or belongs to another account." },
        403
      );
    }
    const response = privateResponse({ ok: true, activeOrgId: orgId });
    response.cookies.set(ACTIVE_ORG_COOKIE, orgId, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
    });
    response.cookies.set(INVITE_TOKEN_COOKIE, "", {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 0,
    });
    return response;
  } catch (error) {
    captureError(error, { scope: "api.invitations.accept.POST" });
    return privateResponse({ error: "Invitation acceptance failed. Try again." }, 500);
  }
}
