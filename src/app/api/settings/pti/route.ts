import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { logActionCritical } from "@/lib/audit-critical";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { ptiSettingsPatchSchema } from "@/lib/pti-settings-contract";
import { readPtiSettings, updatePtiSettings } from "@/lib/pti-settings";

export async function GET() {
  const actor = await requireRole(["admin"]);
  if (actor instanceof NextResponse) return actor;
  try {
    return NextResponse.json(await readPtiSettings(actor.orgId));
  } catch (error) {
    captureError(error, { scope: "api.settings.pti.GET", extra: { orgId: actor.orgId } });
    return NextResponse.json({ error: "Failed to load inspection settings." }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const actor = await requireRole(["admin"]);
  if (actor instanceof NextResponse) return actor;
  const parsed = ptiSettingsPatchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Choose a valid inspection policy." }, { status: 400 });
  }
  try {
    const settings = await withOrg(actor.orgId, async (tx) => {
      const updated = await updatePtiSettings(tx, actor.orgId, parsed.data);
      await logActionCritical(actor, {
        action: "pti.settings.update",
        entityType: "OrgConfig",
        entityId: actor.orgId,
        changes: { before: updated.before, after: updated.after },
        route: "PATCH /api/settings/pti",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx);
      return updated.after;
    });
    return NextResponse.json(settings);
  } catch (error) {
    captureError(error, { scope: "api.settings.pti.PATCH", extra: { orgId: actor.orgId } });
    return NextResponse.json({ error: "Failed to save inspection settings." }, { status: 500 });
  }
}
