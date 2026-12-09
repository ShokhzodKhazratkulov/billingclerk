/**
 * Invitation management (invite-only signup). Owner/admin invites an email;
 * only invited emails can create an account (gate enforced in src/lib/auth.ts).
 *
 * GET    → list invitations for the caller's org (+ ones that create a new org)
 * POST   → create a pending invitation for an email
 * DELETE → revoke a pending (un-accepted) invitation
 *
 * All role-gated to owner/admin and scoped to the caller's org.
 */
import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { clientIp } from "@/lib/client-ip";
import prisma from "@/lib/db";
import { requireRole } from "@/lib/require-role";
import { logAction } from "@/lib/audit";
import { parseOr400, inviteSchema } from "@/lib/validation";
import { sendEmail } from "@/lib/email";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { buildInvitationEmail } from "@/lib/invitation-email";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { invitationStatus } from "@/lib/team-access";

/** App base URL for invite links (QBO already uses APP_URL; fall back to auth URL). */
function appUrl(): string {
  return (process.env.APP_URL || process.env.BETTER_AUTH_URL || "https://haulspan.app").replace(/\/$/, "");
}

export async function GET() {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;
  // Invitations into THIS org (orgId match). New-org invites (orgId null) are
  // platform-level and not shown per-org.
  const invites = await prisma.invitation.findMany({
    where: { orgId: org.orgId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      email: true,
      role: true,
      driverId: true,
      acceptedAt: true,
      expiresAt: true,
      createdAt: true,
      invitedBy: true,
    },
  });
  const now = new Date();
  return NextResponse.json(invites.map((invite) => ({
    ...invite,
    status: invitationStatus(invite, now),
  })));
}

export async function POST(request: NextRequest) {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(inviteSchema, await request.json());
    if (parsed instanceof NextResponse) return parsed;
    const email = parsed.email.toLowerCase();

    // "Already has an account" must mean "already in THIS org", not "exists
    // anywhere" — invites are per-org now, and a person can belong to multiple
    // orgs. Check for an existing membership (active OR suspended) in THIS org;
    // if found, steer the admin to member management instead of a duplicate invite.
    const existingUser = await prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existingUser) {
      const membership = await prisma.userOrganization.findFirst({
        where: { userId: existingUser.id, orgId: org.orgId },
        select: { status: true },
      });
      if (membership) {
        const msg =
          membership.status === "suspended"
            ? "That person is a suspended member of your organization. Reinstate them instead."
            : "That person is already a member of your organization.";
        return NextResponse.json({ error: msg }, { status: 409 });
      }
      // User exists elsewhere but not in this org → fall through and invite them
      // into this org (a fresh per-org invite). This is the cross-org join path.
    }

    // One invite per (email, org). Re-inviting the same email into the same org
    // refreshes the SAME row (rotates token, resets the 14-day window + acceptedAt
    // so a re-invite never dead-ends). An invite for this email in ANOTHER org is
    // a different row and is untouched.
    //
    // upsert on the @@unique([email, orgId]) key (not find-then-create/update):
    // two concurrent first-invites for the same (email, org) would otherwise both
    // see no row, both insert, and the second would hit a raw P2002 500. The
    // upsert collapses that race to a single refreshed row. orgId is always a
    // concrete id here (an admin invites into their OWN org), never null, so the
    // compound key is well-defined.
    const expiresAt = new Date(Date.now() + 14 * 86_400_000);
    const token = crypto.randomBytes(32).toString("base64url");
    const role = parsed.role || "dispatcher";
    const driverId = role === "driver" ? parsed.driverId : null;

    // Privilege ceiling: only an OWNER may invite a new owner. An admin inviting
    // someone as owner would be privilege escalation around the members-route
    // ceiling (members/route.ts:73-76). Mirror that guard here — the invite path
    // is otherwise an unguarded backdoor around it (audit #2).
    if (role === "owner" && org.role !== "owner") {
      return NextResponse.json(
        { error: "Only an owner can invite an owner." },
        { status: 403 }
      );
    }
    if (role === "driver") {
      const { driver, linkedMember } = await withOrg(org.orgId, async (tx) => ({
        driver: await tx.driver.findUnique({
          where: { orgId_id: { orgId: org.orgId, id: driverId! } },
          select: { status: true },
        }),
        linkedMember: await tx.userOrganization.findFirst({
          where: { orgId: org.orgId, driverId: driverId! },
          select: { id: true },
        }),
      }));
      if (!driver || driver.status !== "Active") {
        return NextResponse.json(
          { error: "Select an active driver from this organization." },
          { status: 409 }
        );
      }
      if (linkedMember) {
        return NextResponse.json(
          { error: "That driver already has a linked account. Manage their existing membership instead." },
          { status: 409 }
        );
      }
    }

    const invite = await prisma.invitation.upsert({
      where: { email_orgId: { email, orgId: org.orgId } },
      create: {
        email,
        orgId: org.orgId,
        role,
        driverId,
        invitedBy: org.email,
        expiresAt,
        token,
      },
      update: {
        role,
        driverId,
        invitedBy: org.email,
        expiresAt,
        token,
        acceptedAt: null,
      },
    });

    // Link-only creation never enters the email transport. The org-wide email
    // shutdown remains enforced by sendEmail for callers requesting delivery.
    const link = `${appUrl()}/accept-invite?token=${token}`;
    let emailed = false;
    if (parsed.delivery === "email") {
      const content = buildInvitationEmail({ email, invitedBy: org.email, role: invite.role, link });
      ({ ok: emailed } = await sendEmail(
        email,
        content.subject,
        content.body,
        { orgId: org.orgId, html: content.html }
      ));
    }

    // AuditLog is RLS-governed (P3). This route's mutation is on Invitation
    // (non-governed), but the audit write needs the GUC or it'd be silently
    // dropped under rls_app (logAction is fail-open). Scope just the audit write.
    await withOrg(org.orgId, (tx) =>
      logAction(org, {
        action: "invitation.create",
        entityType: "Invitation",
        entityId: invite.id,
        changes: { email, role: invite.role, driverId: invite.driverId, emailed, delivery: parsed.delivery },
        route: "POST /api/invitations",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx)
    );
    // Return the link so the owner can copy/share it if email didn't go (e.g.
    // RESEND_API_KEY unset). The token is only exposed here to the inviting admin.
    return NextResponse.json({
      id: invite.id,
      email: invite.email,
      role: invite.role,
      driverId: invite.driverId,
      emailed,
      link,
      expiresAt: invite.expiresAt,
      delivery: parsed.delivery,
    });
  } catch (e) {
    if (isUniqueViolation(e)) {
      return NextResponse.json(
        { error: "That driver already has a pending account invitation." },
        { status: 409 }
      );
    }
    captureError(e, { scope: "api.invitations.POST" });
    return NextResponse.json({ error: "Failed to invite" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });

  // Scope to this org + only un-accepted invites (can't revoke a live member here).
  const deleted = await prisma.invitation.deleteMany({
    where: { id, orgId: org.orgId, acceptedAt: null },
  });
  if (deleted.count === 0) {
    return NextResponse.json({ error: "Invitation not found or already accepted." }, { status: 404 });
  }
  // AuditLog is RLS-governed → scope the audit write (see POST note above).
  await withOrg(org.orgId, (tx) =>
    logAction(org, {
      action: "invitation.revoke",
      entityType: "Invitation",
      entityId: id,
      route: "DELETE /api/invitations",
      ip: clientIp(request),
      userAgent: request.headers.get("user-agent") ?? undefined,
    }, tx)
  );
  return NextResponse.json({ success: true });
}
