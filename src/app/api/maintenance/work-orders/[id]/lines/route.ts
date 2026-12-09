import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { WORK_ORDER_WRITE_ROLES, refusalResponse, workOrderErrorResponse, workOrderJsonBody } from "@/lib/maintenance/route-support";
import { workOrderLineCreateSchema } from "@/lib/maintenance/validation";
import { addLine } from "@/lib/maintenance/write";
import { requireFleetAssetWritesEnabledTx } from "@/lib/trips/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/maintenance/work-orders/[id]/lines — one priced line; the order's
 *  totalCents is recomputed under the row lock and returned with the line. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole(WORK_ORDER_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const body = await workOrderJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(workOrderLineCreateSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      await requireFleetAssetWritesEnabledTx(tx, org.orgId);
      const write = await addLine(tx, org.orgId, id, parsed);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: "maintenance.workOrder.line.add",
          entityType: "WorkOrder",
          entityId: id,
          changes: { lineId: write.line.id, after: parsed, totalCents: write.order.totalCents },
          route: "POST /api/maintenance/work-orders/[id]/lines",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ line: result.line, order: result.order }, { status: 201 });
  } catch (error) {
    return workOrderErrorResponse(error, "api.maintenance.workOrder.lines.POST", { orgId: org.orgId });
  }
}
