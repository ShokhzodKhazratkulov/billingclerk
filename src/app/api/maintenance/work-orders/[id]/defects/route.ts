import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { WORK_ORDER_WRITE_ROLES, refusalResponse, workOrderErrorResponse, workOrderJsonBody } from "@/lib/maintenance/route-support";
import { workOrderDefectLinkSchema } from "@/lib/maintenance/validation";
import { linkDefect, unlinkDefect } from "@/lib/maintenance/write";
import { requireFleetAssetWritesEnabledTx } from "@/lib/trips/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

async function handle(request: NextRequest, { params }: Ctx, link: boolean) {
  const org = await requireRole(WORK_ORDER_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const body = await workOrderJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(workOrderDefectLinkSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      await requireFleetAssetWritesEnabledTx(tx, org.orgId);
      const write = link
        ? await linkDefect(tx, org.orgId, id, parsed.defectId)
        : await unlinkDefect(tx, org.orgId, id, parsed.defectId);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: link ? "maintenance.workOrder.defect.link" : "maintenance.workOrder.defect.unlink",
          entityType: "WorkOrder",
          entityId: id,
          changes: { defectId: parsed.defectId },
          route: `${link ? "POST" : "DELETE"} /api/maintenance/work-orders/[id]/defects`,
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ order: result.order, defectId: result.defectId });
  } catch (error) {
    return workOrderErrorResponse(error, `api.maintenance.workOrder.defects.${link ? "POST" : "DELETE"}`, { orgId: org.orgId });
  }
}

/** POST …/defects `{ defectId }` — hand a DVIR defect to this order. */
export async function POST(request: NextRequest, ctx: Ctx) { return handle(request, ctx, true); }
/** DELETE …/defects `{ defectId }` — take it back (only while the order is live). */
export async function DELETE(request: NextRequest, ctx: Ctx) { return handle(request, ctx, false); }
