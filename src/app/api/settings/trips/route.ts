import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { logActionCritical } from "@/lib/audit-critical";
import { captureError } from "@/lib/observe";
import { requireOrgSession } from "@/lib/require-auth";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { tripSettingsPatchSchema } from "@/lib/trips/settings-contract";
import { readTripSettings, updateTripSettingsTx } from "@/lib/trips/settings";

export async function GET() {
  const actor = await requireOrgSession();
  if (actor instanceof NextResponse) return actor;
  try {
    return NextResponse.json(await readTripSettings(actor.orgId));
  } catch (error) {
    captureError(error, { scope: "api.settings.trips.GET", extra: { orgId: actor.orgId } });
    return NextResponse.json({ error: "Failed to load Trip settings" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const actor = await requireRole(["admin"]);
  if (actor instanceof NextResponse) return actor;
  const patch = parseOr400(tripSettingsPatchSchema, await request.json().catch(() => null));
  if (patch instanceof NextResponse) return patch;
  try {
    const result = await withOrg(actor.orgId, async (tx) => {
      const updated = await updateTripSettingsTx(tx, actor.orgId, patch);
      await logActionCritical(
        actor,
        {
          action: "trip.settings.update",
          entityType: "OrgConfig",
          entityId: actor.orgId,
          changes: { before: updated.before, after: updated.after },
          route: "PATCH /api/settings/trips",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return updated.after;
    });
    return NextResponse.json(result);
  } catch (error) {
    captureError(error, { scope: "api.settings.trips.PATCH", extra: { orgId: actor.orgId } });
    return NextResponse.json({ error: "Failed to save Trip settings" }, { status: 500 });
  }
}
