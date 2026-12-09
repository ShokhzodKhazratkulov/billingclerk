import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { logActionCritical } from "@/lib/audit-critical";
import { captureError } from "@/lib/observe";
import { requireOrgSession } from "@/lib/require-auth";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { complianceSettingsPatchSchema } from "@/lib/compliance/settings-contract";
import { readComplianceSettings, updateComplianceSettingsTx } from "@/lib/compliance/settings";

// FND-2 in-app half (spec §5.3). GET = any org session — every read surface
// (the badge, both tables) needs the map to render a row's threshold. PATCH
// = admin only, matching src/app/api/settings/trips/route.ts:24 — lead days
// govern what the WHOLE ORG gets nagged about, a policy decision (§13 D-8
// reasoning applied one level up: this is a genuinely org-wide setting, not
// a per-subject write like POST /api/compliance/documents).

export async function GET() {
  const actor = await requireOrgSession();
  if (actor instanceof NextResponse) return actor;
  try {
    return NextResponse.json(await readComplianceSettings(actor.orgId));
  } catch (error) {
    captureError(error, { scope: "api.settings.compliance.GET", extra: { orgId: actor.orgId } });
    return NextResponse.json({ error: "Failed to load compliance settings" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const actor = await requireRole(["admin"]);
  if (actor instanceof NextResponse) return actor;
  const patch = parseOr400(complianceSettingsPatchSchema, await request.json().catch(() => null));
  if (patch instanceof NextResponse) return patch;
  try {
    const result = await withOrg(actor.orgId, async (tx) => {
      const updated = await updateComplianceSettingsTx(tx, actor.orgId, patch);
      await logActionCritical(
        actor,
        {
          action: "compliance.settings.update",
          entityType: "OrgConfig",
          entityId: actor.orgId,
          changes: { before: updated.before, after: updated.after },
          route: "PATCH /api/settings/compliance",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return updated.after;
    });
    return NextResponse.json(result);
  } catch (error) {
    captureError(error, { scope: "api.settings.compliance.PATCH", extra: { orgId: actor.orgId } });
    return NextResponse.json({ error: "Failed to save compliance settings" }, { status: 500 });
  }
}
