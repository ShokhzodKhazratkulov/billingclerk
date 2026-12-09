import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import {
  FLEET_RETIRE_ROLES, fleetErrorResponse, fleetJsonBody, parseUnitKind, refusalResponse,
} from "@/lib/fleet/route-support";
import { unitArchiveSchema } from "@/lib/fleet/validation";
import { setUnitArchived } from "@/lib/fleet/write";
import { requireFleetAssetWritesEnabledTx } from "@/lib/trips/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ kind: string; id: string }> };

/** PATCH /api/fleet/[kind]/[id]/archive — `{ archived: true|false }`. The
 *  FIRST writer of Truck/Trailer.archivedAt: admin only (owner bypasses),
 *  refused while a driver, active trip or active load still uses the unit
 *  (fleet/write.ts — the refusal carries the deciding fact, C-18). */
export async function PATCH(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(FLEET_RETIRE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { kind: rawKind, id } = await params;
    const kind = parseUnitKind(rawKind);
    if (kind instanceof NextResponse) return kind;
    const body = await fleetJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(unitArchiveSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      await requireFleetAssetWritesEnabledTx(tx, org.orgId);
      const write = await setUnitArchived(tx, org.orgId, kind, id, parsed.archived);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: `fleet.${kind}.${parsed.archived ? "archive" : "restore"}`,
          entityType: kind === "truck" ? "Truck" : "Trailer",
          entityId: id,
          changes: { before: write.before, after: { archivedAt: write.unit.archivedAt } },
          route: "PATCH /api/fleet/[kind]/[id]/archive",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ kind, unit: result.unit });
  } catch (error) {
    return fleetErrorResponse(error, "api.fleet.unit.archive.PATCH", { orgId: org.orgId });
  }
}
