/**
 * The caller's own identity + per-org role (P-wiring). Any authenticated org
 * member can read THEIR OWN profile — unlike /api/members (admin-gated), this is
 * self-scoped, so a driver/readonly/accountant can see their real name, email,
 * and role instead of the old hardcoded "Billing Admin" placeholder.
 *
 * GET → { email, name, role } for the signed-in user in their active org.
 *
 * Role is the RBAC source of truth (UserOrganization.role) that require-role.ts
 * enforces — so the Profile screen's identity + permission badges now match what
 * the server actually grants, instead of a constant shown to everyone.
 */
import { NextResponse } from "next/server";
import prisma from "@/lib/db";
import { requireMemberSession } from "@/lib/require-auth";

export async function GET() {
  const org = await requireMemberSession();
  if (org instanceof NextResponse) return org; // 401 (no session) / 403 (no org)

  // requireMemberSession gives userId/email/orgId/role; pull the display name off
  // the User row (not on the session shape). Email/role come from the session.
  const user = await prisma.user.findUnique({
    where: { id: org.userId },
    select: { name: true, email: true },
  });

  return NextResponse.json({
    email: user?.email ?? org.email,
    name: user?.name ?? null,
    role: org.role,
  });
}
