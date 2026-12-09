import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { listExpiringDocuments } from "@/lib/compliance-expiring";
import { MAX_ALERT_WINDOW_DAYS } from "@/lib/compliance-shared";
import { fleetDocsAttentionByUnit, readUnit } from "@/lib/fleet/read";
import {
  FLEET_READ_ROLES, FLEET_WRITE_ROLES, fleetErrorResponse, fleetJsonBody, parseUnitKind, refusalResponse,
} from "@/lib/fleet/route-support";
import { unitPatchSchemaFor } from "@/lib/fleet/validation";
import { updateUnit } from "@/lib/fleet/write";
import { requireFleetAssetWritesEnabledTx } from "@/lib/trips/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ kind: string; id: string }> };

/** GET /api/fleet/[kind]/[id] — the unit detail (FLT-9). Archived units are
 *  readable (restore lives here); a cross-org or unknown id is a 404 that is
 *  byte-identical to an unknown kind (C-6). */
export async function GET(_request: NextRequest, { params }: Ctx) {
  const org = await requireRole(FLEET_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { kind: rawKind, id } = await params;
    const kind = parseUnitKind(rawKind);
    if (kind instanceof NextResponse) return kind;
    const detail = await withOrg(org.orgId, (tx) => readUnit(tx, org.orgId, kind, id));
    if (!detail) return NextResponse.json({ error: "not-found" }, { status: 404 });
    const expiring = await listExpiringDocuments(org.orgId, {
      days: MAX_ALERT_WINDOW_DAYS,
      includeInactive: true,
      scope: "due",
    });
    const key = `${kind === "truck" ? "Truck" : "Trailer"}:${id}`;
    const docs = fleetDocsAttentionByUnit(expiring.rows)[key] ?? { due: 0, expired: 0 };
    return NextResponse.json({ ...detail, docs });
  } catch (error) {
    return fleetErrorResponse(error, "api.fleet.unit.GET", { orgId: org.orgId });
  }
}

/** PATCH /api/fleet/[kind]/[id] — edit fields. The body is the kind's strict
 *  patch schema (fleet/validation.ts): `archivedAt` and any unknown key 400
 *  (C-2). Gated by the same org-level fleet-assets switch as POST /api/fleet. */
export async function PATCH(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(FLEET_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { kind: rawKind, id } = await params;
    const kind = parseUnitKind(rawKind);
    if (kind instanceof NextResponse) return kind;
    const body = await fleetJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(unitPatchSchemaFor(kind), body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      await requireFleetAssetWritesEnabledTx(tx, org.orgId);
      const write = kind === "truck"
        ? await updateUnit(tx, org.orgId, "truck", id, parsed as Parameters<typeof updateUnit<"truck">>[4])
        : await updateUnit(tx, org.orgId, "trailer", id, parsed as Parameters<typeof updateUnit<"trailer">>[4]);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: kind === "truck" ? "fleet.truck.update" : "fleet.trailer.update",
          entityType: kind === "truck" ? "Truck" : "Trailer",
          entityId: id,
          changes: { before: write.before, after: parsed },
          route: "PATCH /api/fleet/[kind]/[id]",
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
    return fleetErrorResponse(error, "api.fleet.unit.PATCH", { orgId: org.orgId });
  }
}
