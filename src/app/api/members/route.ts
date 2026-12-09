/**
 * Member management for an org (P2.5). Owner/admin can list members, change a
 * member's role, suspend/reinstate, or hard-remove. The LAST owner is protected:
 * they can't be demoted, suspended, or removed (no orphaned org).
 *
 * GET  → list active+suspended members (with user email/name + role + status)
 * PUT  → change role and/or status of a membership { id, role?, status? }
 * DELETE ?id= → hard-remove a membership
 *
 * Role-gated to owner/admin, scoped to the caller's org.
 */
import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import prisma from "@/lib/db";
import { requireRole } from "@/lib/require-role";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { parseOr400, ORG_ROLES } from "@/lib/validation";
import { captureError } from "@/lib/observe";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { z } from "zod";

const updateSchema = z.object({
  id: z.string().min(1),
  role: z.enum(ORG_ROLES).optional(),
  status: z.enum(["active", "suspended"]).optional(),
  driverId: z.string().min(1).max(200).optional().nullable(),
});

/** Thrown inside a tx when an action would remove the last active owner. */
class LastOwnerError extends Error {
  constructor() {
    super("last owner");
    this.name = "LastOwnerError";
  }
}

class DriverLinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DriverLinkError";
  }
}

export async function GET() {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;
  const members = await withOrg(org.orgId, (tx) =>
    tx.userOrganization.findMany({
      where: { orgId: org.orgId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        role: true,
        status: true,
        driverId: true,
        createdAt: true,
        user: { select: { email: true, name: true } },
        driver: { select: { id: true, name: true, status: true } },
      },
    })
  );
  return NextResponse.json(members);
}

export async function PUT(request: NextRequest) {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(updateSchema, await request.json());
    if (parsed instanceof NextResponse) return parsed;

    // Scope to this org — never touch another tenant's membership.
    const member = await prisma.userOrganization.findFirst({
      where: { id: parsed.id, orgId: org.orgId },
    });
    if (!member) return NextResponse.json({ error: "Member not found" }, { status: 404 });

    // No self-modification: an admin can't suspend/remove/demote their OWN
    // membership (lockout + bypass of last-owner protection on themselves).
    if (member.userId === org.userId) {
      return NextResponse.json({ error: "You can't change your own membership." }, { status: 409 });
    }

    // Privilege ceiling: only an OWNER may grant or alter the owner role. An
    // admin promoting someone (or self) to owner would be privilege escalation.
    const touchingOwner = parsed.role === "owner" || member.role === "owner";
    if (touchingOwner && org.role !== "owner") {
      return NextResponse.json({ error: "Only an owner can manage owner-level access." }, { status: 403 });
    }

    // Transactional last-owner guard. The count + update must be atomic, else
    // two concurrent demotions could each see "2 owners" and both proceed,
    // leaving zero. Re-check the count INSIDE the tx before writing.
    const updated = await withOrg(org.orgId, async (tx) => {
      const demoting = !!parsed.role && parsed.role !== "owner";
      const suspending = !!parsed.status && parsed.status !== "active";
      if ((member.role === "owner" && member.status === "active") && (demoting || suspending)) {
        const owners = await tx.userOrganization.count({
          where: { orgId: org.orgId, role: "owner", status: "active" },
        });
        if (owners <= 1) {
          throw new LastOwnerError();
        }
      }
      const targetRole = parsed.role ?? member.role;
      const targetStatus = parsed.status ?? member.status;
      let driverId = member.driverId;
      if (targetRole !== "driver") {
        if (parsed.driverId) {
          throw new DriverLinkError("Only driver memberships can link a driver.");
        }
        driverId = null;
      } else if (parsed.driverId !== undefined) {
        driverId = parsed.driverId;
      }
      if (targetRole === "driver" && targetStatus === "active") {
        if (!driverId) {
          throw new DriverLinkError("Select the driver this account belongs to.");
        }
        const driver = await tx.driver.findUnique({
          where: { orgId_id: { orgId: org.orgId, id: driverId } },
          select: { status: true },
        });
        if (!driver || driver.status !== "Active") {
          throw new DriverLinkError("Select an active driver from this organization.");
        }
      }
      return tx.userOrganization.update({
        where: { id: member.id },
        data: {
          ...(parsed.role ? { role: parsed.role } : {}),
          ...(parsed.status ? { status: parsed.status } : {}),
          driverId,
        },
      });
    });

    // AuditLog is RLS-governed (P3). The membership mutation above is on
    // UserOrganization (non-governed), but the audit write needs the GUC or it'd
    // be silently dropped under rls_app (logAction is fail-open). Scope it.
    await withOrg(org.orgId, (tx) =>
      logAction(org, {
        action: "member.update",
        entityType: "UserOrganization",
        entityId: member.id,
        changes: { role: parsed.role, status: parsed.status, driverId: updated.driverId },
        route: "PUT /api/members",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx)
    );
    return NextResponse.json({
      id: updated.id,
      role: updated.role,
      status: updated.status,
      driverId: updated.driverId,
    });
  } catch (e) {
    if (e instanceof LastOwnerError) {
      return NextResponse.json(
        { error: "Can't demote or suspend the last owner. Promote another owner first." },
        { status: 409 }
      );
    }
    if (e instanceof DriverLinkError) {
      return NextResponse.json({ error: e.message }, { status: 409 });
    }
    if (isUniqueViolation(e)) {
      return NextResponse.json(
        { error: "That driver is already linked to another member in this organization." },
        { status: 409 }
      );
    }
    captureError(e, { scope: "api.members.PUT" });
    return NextResponse.json({ error: "Failed to update member" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });

  const member = await prisma.userOrganization.findFirst({
    where: { id, orgId: org.orgId },
    include: { user: { select: { email: true } } },
  });
  if (!member) return NextResponse.json({ error: "Member not found" }, { status: 404 });

  // No self-removal (lockout). Only an owner may remove an owner.
  if (member.userId === org.userId) {
    return NextResponse.json({ error: "You can't remove your own membership." }, { status: 409 });
  }
  if (member.role === "owner" && org.role !== "owner") {
    return NextResponse.json({ error: "Only an owner can remove an owner." }, { status: 403 });
  }

  try {
    // Transactional last-owner guard: re-count owners inside the tx so two
    // concurrent removals can't both pass the check and leave zero owners.
    await prisma.$transaction(async (tx) => {
      if (member.role === "owner" && member.status === "active") {
        const owners = await tx.userOrganization.count({
          where: { orgId: org.orgId, role: "owner", status: "active" },
        });
        if (owners <= 1) throw new LastOwnerError();
      }
      await tx.userOrganization.delete({ where: { id: member.id } });

      // Full offboard: removing the membership must also clear THIS org's signup
      // gate, or the user can never be re-invited here. A leftover accepted
      // Invitation would block POST /invitations and the before-hook in auth.ts.
      // Invites are per-(email, org) now, so deleting by (email, orgId) removes
      // exactly this org's invite and never touches another tenant's row.
      const email = member.user?.email?.toLowerCase();
      if (email) {
        await tx.invitation.deleteMany({ where: { email, orgId: org.orgId } });
        // Delete the now-orphaned User, but ONLY if they have no membership in
        // any OTHER org (a user can belong to multiple orgs). A pending invite in
        // another org is keyed by email (not userId), so it SURVIVES this delete
        // and that org can still onboard them cleanly via their token. Leaving an
        // orphan User with zero memberships would put a future re-signup in no-org
        // limbo, so we wipe it. UserOrganization/Session/Account cascade off User.
        const otherMemberships = await tx.userOrganization.count({
          where: { userId: member.userId },
        });
        if (otherMemberships === 0) {
          await tx.user.delete({ where: { id: member.userId } });
        }
      }
    });
  } catch (e) {
    if (e instanceof LastOwnerError) {
      return NextResponse.json(
        { error: "Can't remove the last owner. Promote another owner first." },
        { status: 409 }
      );
    }
    captureError(e, { scope: "api.members.DELETE" });
    return NextResponse.json({ error: "Failed to remove member" }, { status: 500 });
  }

  // AuditLog is RLS-governed → scope the audit write (see PUT note above).
  await withOrg(org.orgId, (tx) =>
    logAction(org, {
      action: "member.remove",
      entityType: "UserOrganization",
      entityId: member.id,
      route: "DELETE /api/members",
      ip: clientIp(request),
      userAgent: request.headers.get("user-agent") ?? undefined,
    }, tx)
  );
  return NextResponse.json({ success: true });
}
