import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { WORK_ORDER_WRITE_ROLES, refusalResponse, workOrderErrorResponse, workOrderJsonBody } from "@/lib/maintenance/route-support";
import { workOrderLineUpdateSchema } from "@/lib/maintenance/validation";
import { removeLine, updateLine } from "@/lib/maintenance/write";
import { requireFleetAssetWritesEnabledTx } from "@/lib/trips/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; lineId: string }> };

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(WORK_ORDER_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id, lineId } = await params;
    const body = await workOrderJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(workOrderLineUpdateSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      await requireFleetAssetWritesEnabledTx(tx, org.orgId);
      const write = await updateLine(tx, org.orgId, id, lineId, parsed);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: "maintenance.workOrder.line.update",
          entityType: "WorkOrder",
          entityId: id,
          changes: { lineId, before: write.before, after: parsed, totalCents: write.order.totalCents },
          route: "PATCH /api/maintenance/work-orders/[id]/lines/[lineId]",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ line: result.line, order: result.order });
  } catch (error) {
    return workOrderErrorResponse(error, "api.maintenance.workOrder.line.PATCH", { orgId: org.orgId });
  }
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(WORK_ORDER_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id, lineId } = await params;
    const result = await withOrg(org.orgId, async (tx) => {
      await requireFleetAssetWritesEnabledTx(tx, org.orgId);
      const write = await removeLine(tx, org.orgId, id, lineId);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: "maintenance.workOrder.line.remove",
          entityType: "WorkOrder",
          entityId: id,
          changes: { lineId, before: write.removed, totalCents: write.order.totalCents },
          route: "DELETE /api/maintenance/work-orders/[id]/lines/[lineId]",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ order: result.order });
  } catch (error) {
    return workOrderErrorResponse(error, "api.maintenance.workOrder.line.DELETE", { orgId: org.orgId });
  }
}
