import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { readInspection } from "@/lib/roadside/read";
import { archiveInspection, restoreInspection, updateInspectionHeader } from "@/lib/roadside/write";
import { roadsideArchiveSchema, roadsideInspectionUpdateSchema } from "@/lib/roadside/validation";
import { refusalResponse, roadsideErrorResponse, roadsideInspectionWire, roadsideJsonBody } from "@/lib/roadside/route-support";

// One inspection (ARCH-SPEC-tree2 §6 rows 3-4). GET: the four read roles;
// archived rows ARE readable by id (the drawer's read-only archived mode).
// PATCH is body-discriminated: an `archived` key selects the admin-only
// archive/restore branch (the closest thing to a delete this design has);
// otherwise the header patch (admin|dispatcher, Open rows only — a certified
// or closed report's identity is what the stamp certified, F1/C-30; the
// writer answers header-frozen 409). Status is NEVER a PATCH field (§0.1).

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: Ctx) {
  const org = await requireRole(["admin", "dispatcher", "accountant", "readonly"]);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const detail = await withOrg(org.orgId, (tx) => readInspection(tx, org.orgId, id));
    if (!detail) return NextResponse.json({ error: "not-found" }, { status: 404 });
    const { violations, ...inspection } = detail;
    return NextResponse.json({
      inspection: roadsideInspectionWire(inspection, org.orgId),
      violations,
    });
  } catch (error) {
    return roadsideErrorResponse(error, "api.safety.roadside.id.GET", { orgId: org.orgId });
  }
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  // The discriminator lives in the body, so it is read before the gate is
  // chosen; the SESSION is still resolved exactly once and nothing tenant-
  // scoped runs before requireRole answers.
  const body = await roadsideJsonBody(request);
  if (body instanceof NextResponse) return body;
  const isArchiveBranch = typeof body === "object" && body !== null && "archived" in body;
  const org = await requireRole(isArchiveBranch ? ["admin"] : ["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const ip = clientIp(request);
    const userAgent = request.headers.get("user-agent") ?? undefined;
    if (isArchiveBranch) {
      const parsed = parseOr400(roadsideArchiveSchema, body);
      if (parsed instanceof NextResponse) return parsed;
      const action = parsed.archived ? archiveInspection : restoreInspection;
      const actionName = parsed.archived ? "roadside.archive" : "roadside.restore";
      const result = await withOrg(org.orgId, async (tx) => {
        const outcome = await action(tx, org.orgId, id);
        if (!outcome.ok) return outcome;
        await logAction(
          org,
          { action: actionName, entityType: "RoadsideInspection", entityId: id, route: "PATCH /api/safety/roadside/[id]", ip, userAgent },
          tx
        );
        return outcome;
      });
      if (!result.ok) return refusalResponse(result.refusal);
      return NextResponse.json({ success: true });
    }
    const parsed = parseOr400(roadsideInspectionUpdateSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await updateInspectionHeader(tx, org.orgId, id, parsed);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: "roadside.updateHeader",
          entityType: "RoadsideInspection",
          entityId: id,
          changes: { after: parsed },
          route: "PATCH /api/safety/roadside/[id]",
          ip,
          userAgent,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({
      inspection: roadsideInspectionWire(result.inspection, org.orgId),
    });
  } catch (error) {
    return roadsideErrorResponse(error, "api.safety.roadside.id.PATCH", { orgId: org.orgId });
  }
}
