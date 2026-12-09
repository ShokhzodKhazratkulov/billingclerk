/**
 * Onboarding checklist status (Phase 7 #3). One aggregate endpoint so the
 * dashboard fires ONE request, not five — and so the member/invite booleans are
 * computed server-side (those tables are admin-only reads; the checklist only
 * needs a yes/no, never the member data itself).
 *
 * GET  → { steps: {team, driver, broker, load, qbo}, dismissed, complete }
 *        requireOrgSession — any member sees the checklist. Each step is
 *        "does this org have >=1 of X yet". No member data is returned, only
 *        the five booleans + the dismissed flag.
 * PUT  → { dismissed: boolean }  requireRole(admin) — dismissal is per-ORG
 *        (shared across the team, stored in OrgConfig), so gate it like the
 *        other org-level writes; a dispatcher shouldn't hide the org's checklist.
 *
 * Tenancy: Load/Driver/Customer are RLS-governed → counted inside withOrg.
 * UserOrganization/Invitation are BOOTSTRAP_EXEMPT (no orgId-based RLS) →
 * plain prisma with an explicit orgId filter, exactly like the members route.
 */
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { requireOrgSession } from "@/lib/require-auth";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { isOrgConnected } from "@/lib/qbo/client";
import { getOrgConfig, setOrgConfig } from "@/lib/org-config";
import { logAction } from "@/lib/audit";
import { parseOr400 } from "@/lib/validation";
import { captureError } from "@/lib/observe";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ONBOARDING_DISMISSED_KEY = "onboarding_dismissed";

export async function GET() {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;

  try {
    // Tenant-table counts (Load/Driver/Customer are RLS-governed) in one tx.
    const [drivers, brokers, loads] = await withOrg(org.orgId, (tx) =>
      Promise.all([
        tx.driver.count({ where: { orgId: org.orgId } }),
        tx.customer.count({ where: { orgId: org.orgId } }),
        tx.load.count({ where: { orgId: org.orgId } }),
      ])
    );

    // Members/invitations are bootstrap-exempt (no RLS) — plain prisma with an
    // explicit orgId filter (same as the members route).
    //
    // "Invited your team" = a second member exists OR a genuine OUTBOUND invite
    // is still pending. inviteCount must be filtered to acceptedAt:null AND
    // not-yet-expired: the owner's OWN bootstrap invitation persists as an
    // accepted row (auth.ts stamps acceptedAt, never deletes) and carries a
    // concrete orgId, so an unfiltered count is >0 for EVERY fresh solo org —
    // which would show the very first step as already-done. Accepted rows are
    // covered by memberCount>1 (the person joined); expired rows are dead and
    // must not count. expiresAt:null is a never-expiring invite (e.g. seeded) —
    // but those are always acceptedAt-stamped once used, so acceptedAt:null
    // already excludes them; a still-null-accepted null-expiry invite is a live
    // pending one and correctly counts.
    const now = new Date();
    const [memberCount, pendingInvites, qbo, dismissedRaw] = await Promise.all([
      prisma.userOrganization.count({ where: { orgId: org.orgId } }),
      prisma.invitation.count({
        where: {
          orgId: org.orgId,
          acceptedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
      }),
      isOrgConnected(org.orgId),
      getOrgConfig(org.orgId, ONBOARDING_DISMISSED_KEY),
    ]);

    const steps = {
      team: memberCount > 1 || pendingInvites > 0,
      driver: drivers > 0,
      broker: brokers > 0,
      load: loads > 0,
      qbo,
    };
    const complete = Object.values(steps).every(Boolean);

    return NextResponse.json({
      steps,
      dismissed: dismissedRaw === "1",
      complete,
    });
  } catch (error) {
    captureError(error, { scope: "api.onboarding.GET" });
    return NextResponse.json({ error: "Failed to load onboarding status" }, { status: 500 });
  }
}

const putSchema = z.object({ dismissed: z.boolean() });

export async function PUT(request: NextRequest) {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;

  const body = await request.json().catch(() => ({}));
  const parsed = parseOr400(putSchema, body);
  if (parsed instanceof NextResponse) return parsed;

  try {
    await setOrgConfig(org.orgId, ONBOARDING_DISMISSED_KEY, parsed.dismissed ? "1" : "0", false);
    // Audit inside its own withOrg tx (logAction needs the GUC-carrying tx).
    await withOrg(org.orgId, (tx) =>
      logAction(
        org,
        {
          action: "onboarding.dismiss",
          entityType: "OrgConfig",
          route: "/api/onboarding",
          changes: { after: { dismissed: parsed.dismissed } },
        },
        tx
      )
    );
    return NextResponse.json({ ok: true, dismissed: parsed.dismissed });
  } catch (error) {
    captureError(error, { scope: "api.onboarding.PUT", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to update onboarding status" }, { status: 500 });
  }
}
