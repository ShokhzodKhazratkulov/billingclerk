import { cookies, headers } from "next/headers";
import { NextResponse } from "next/server";
import { auth, provisionFromPendingInvite } from "./auth";
import prisma from "./db";
import { canAccessOffice } from "./office-access";

/**
 * Server-side session gate for API route handlers.
 *
 * The `proxy.ts` boundary does a fast cookie-presence check, but a present
 * cookie is not a valid session — it can be stale, forged, or revoked. Every
 * route handler that touches data must therefore fully validate the session
 * here (defense in depth), failing CLOSED if anything is missing.
 *
 * Usage:
 *   const session = await requireSession();
 *   if (session instanceof NextResponse) return session; // 401, short-circuit
 *   // ...session.user is now guaranteed
 */
export async function requireSession() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return session;
}

export interface OrgSession {
  userId: string;
  email: string;
  orgId: string;
  role: string;
}

export const ACTIVE_ORG_COOKIE = "bc_active_org";

/**
 * Session gate that ALSO resolves the caller's organization + role. Every
 * data route must scope its queries by the returned orgId so one tenant can
 * never read or mutate another's rows. Fails CLOSED: no session → 401, a valid
 * session with no org membership → 403 (a user must belong to an org to act).
 *
 * Returns either an OrgSession or a NextResponse to short-circuit, same shape
 * as requireSession so callers use the identical `instanceof NextResponse` guard.
 */
export async function requireMemberSession(): Promise<OrgSession | NextResponse> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // A user can belong to multiple orgs; default to the first ACTIVE membership.
  // A suspended membership grants NO access (P2.5 member management), so it's
  // excluded — a user suspended everywhere resolves to no org → 403.
  // (A future org-switcher would pass the chosen orgId; we resolve the default.)
  const selectedOrgId = (await cookies()).get(ACTIVE_ORG_COOKIE)?.value;
  let membership =
    selectedOrgId && /^[a-zA-Z0-9_-]+$/.test(selectedOrgId)
      ? await prisma.userOrganization.findFirst({
          where: {
            userId: session.user.id,
            orgId: selectedOrgId,
            status: "active",
          },
        })
      : null;
  membership ??= await prisma.userOrganization.findFirst({
    where: { userId: session.user.id, status: "active" },
    orderBy: [{ createdAt: "asc" }, { orgId: "asc" }],
  });

  // SELF-HEAL the orphan-lockout class: an authenticated user with no active
  // membership but a pending invite was stuck forever, because better-auth never
  // re-runs the signup provisioning hook for an existing account. Re-attempt the
  // idempotent provision here (resolved by the session's verified email), then
  // re-read. A transient first-signup failure now heals on the next request
  // instead of needing manual DB surgery. Best-effort: if the heal itself errors
  // (e.g. another DB blip), fall through to the 403 — the next request retries.
  if (!membership) {
    try {
      const orgId = await provisionFromPendingInvite(session.user.id, session.user.email);
      if (orgId) {
        membership = await prisma.userOrganization.findFirst({
          where: { userId: session.user.id, status: "active" },
          orderBy: [{ createdAt: "asc" }, { orgId: "asc" }],
        });
      }
    } catch (e) {
      console.error("[auth] self-heal provisioning failed", { userId: session.user.id, error: String(e) });
    }
  }

  if (!membership) {
    return NextResponse.json({ error: "No active organization" }, { status: 403 });
  }
  return {
    userId: session.user.id,
    email: session.user.email,
    orgId: membership.orgId,
    role: membership.role,
  };
}

/** Office data is denied by default to Drivers and unknown membership roles.
 * Only self-identity and native context may use requireMemberSession directly.
 * Finer route grants remain layered on this ceiling through requireRole.
 */
export async function requireOrgSession(): Promise<OrgSession | NextResponse> {
  const org = await requireMemberSession();
  if (org instanceof NextResponse) return org;
  if (!canAccessOffice(org.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  return org;
}
