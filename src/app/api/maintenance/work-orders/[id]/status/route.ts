import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import {
  WORK_ORDER_ADMIN_ROLES, WORK_ORDER_WRITE_ROLES, refusalResponse, workOrderErrorResponse, workOrderJsonBody,
} from "@/lib/maintenance/route-support";
import { workOrderStatusSchema } from "@/lib/maintenance/validation";
import { transitionWorkOrder } from "@/lib/maintenance/write";
import { requireFleetAssetWritesEnabledTx } from "@/lib/trips/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/maintenance/work-orders/[id]/status — `{ action }` through the
 *  ONE transition table (vocabulary.ts). Two server-side gates (C-2): the
 *  coarse requireRole, then the BODY-dependent role — `void` and `reopen`
 *  are admin only (a dispatcher may start and complete). `complete` repairs
 *  every open defect handed to the order; the audit row names them. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole(WORK_ORDER_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const body = await workOrderJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(workOrderStatusSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    if ((parsed.action === "void" || parsed.action === "reopen") && org.role !== "owner" && !WORK_ORDER_ADMIN_ROLES.includes(org.role as (typeof WORK_ORDER_ADMIN_ROLES)[number])) {
      return NextResponse.json({ error: "Forbidden", need: WORK_ORDER_ADMIN_ROLES, have: org.role }, { status: 403 });
    }
    const result = await withOrg(org.orgId, async (tx) => {
      await requireFleetAssetWritesEnabledTx(tx, org.orgId);
      const write = await transitionWorkOrder(tx, org.orgId, { userId: org.userId, email: org.email }, id, parsed);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: `maintenance.workOrder.${parsed.action}`,
          entityType: "WorkOrder",
          entityId: id,
          changes: {
            before: { status: write.before },
            after: { status: write.order.status, completedOn: write.order.completedOn, odometerAtClose: write.order.odometerAtClose, voidReason: write.order.voidReason },
            repairedDefectIds: write.repairedDefectIds,
            advancedScheduleIds: write.advancedScheduleIds,
          },
          route: "POST /api/maintenance/work-orders/[id]/status",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ order: result.order, repairedDefectIds: result.repairedDefectIds, advancedScheduleIds: result.advancedScheduleIds });
  } catch (error) {
    return workOrderErrorResponse(error, "api.maintenance.workOrder.status.POST", { orgId: org.orgId });
  }
}
