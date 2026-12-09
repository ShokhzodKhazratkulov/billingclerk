import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { readWorkOrder } from "@/lib/maintenance/read";
import {
  WORK_ORDER_READ_ROLES, WORK_ORDER_WRITE_ROLES, refusalResponse, workOrderErrorResponse, workOrderJsonBody,
} from "@/lib/maintenance/route-support";
import { workOrderUpdateSchema } from "@/lib/maintenance/validation";
import { updateWorkOrderHeader } from "@/lib/maintenance/write";
import { requireFleetAssetWritesEnabledTx } from "@/lib/trips/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/maintenance/work-orders/[id] — the drawer and the print sheet:
 *  header, lines, the defects handed to it. Voided orders are readable. */
export async function GET(_request: NextRequest, { params }: Ctx) {
  const org = await requireRole(WORK_ORDER_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const order = await withOrg(org.orgId, (tx) => readWorkOrder(tx, org.orgId, id));
    if (!order) return NextResponse.json({ error: "not-found" }, { status: 404 });
    return NextResponse.json({ order });
  } catch (error) {
    return workOrderErrorResponse(error, "api.maintenance.workOrder.GET", { orgId: org.orgId });
  }
}

/** PATCH /api/maintenance/work-orders/[id] — the header (never status, never
 *  the total: unknown keys 400). Frozen once Completed/Voided. */
export async function PATCH(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(WORK_ORDER_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const body = await workOrderJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(workOrderUpdateSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      await requireFleetAssetWritesEnabledTx(tx, org.orgId);
      const write = await updateWorkOrderHeader(tx, org.orgId, id, parsed);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: "maintenance.workOrder.update",
          entityType: "WorkOrder",
          entityId: id,
          changes: { after: parsed },
          route: "PATCH /api/maintenance/work-orders/[id]",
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
    return workOrderErrorResponse(error, "api.maintenance.workOrder.PATCH", { orgId: org.orgId });
  }
}
