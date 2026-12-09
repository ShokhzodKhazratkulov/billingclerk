import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { listWorkOrders } from "@/lib/maintenance/read";
import {
  WORK_ORDER_READ_ROLES, WORK_ORDER_WRITE_ROLES, refusalResponse, workOrderErrorResponse, workOrderJsonBody,
} from "@/lib/maintenance/route-support";
import { workOrderCreateSchema, workOrderListQuerySchema } from "@/lib/maintenance/validation";
import { createWorkOrder } from "@/lib/maintenance/write";
import { requireFleetAssetWritesEnabledTx } from "@/lib/trips/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/maintenance/work-orders — the register (FLT-2′). Every schema is
 *  .strict(): a body naming status / totalCents / number 400s (C-2). */
export async function GET(request: NextRequest) {
  const org = await requireRole(WORK_ORDER_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const query = parseOr400(workOrderListQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (query instanceof NextResponse) return query;
    const page = await withOrg(org.orgId, (tx) => listWorkOrders(tx, org.orgId, query));
    return NextResponse.json(page);
  } catch (error) {
    return workOrderErrorResponse(error, "api.maintenance.workOrders.GET", { orgId: org.orgId });
  }
}

/** POST /api/maintenance/work-orders — open one, optionally with initial lines
 *  and DVIR defects handed to it. Gated by the org-level fleet-assets switch. */
export async function POST(request: NextRequest) {
  const org = await requireRole(WORK_ORDER_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const body = await workOrderJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(workOrderCreateSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      await requireFleetAssetWritesEnabledTx(tx, org.orgId);
      const write = await createWorkOrder(tx, org.orgId, { userId: org.userId, email: org.email }, parsed);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: "maintenance.workOrder.create",
          entityType: "WorkOrder",
          entityId: write.order.id,
          changes: {
            number: write.order.number, truckId: write.order.truckId, trailerId: write.order.trailerId,
            totalCents: write.order.totalCents, lines: parsed.lines?.length ?? 0, defectIds: parsed.defectIds ?? [],
          },
          route: "POST /api/maintenance/work-orders",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ order: result.order }, { status: 201 });
  } catch (error) {
    return workOrderErrorResponse(error, "api.maintenance.workOrders.POST", { orgId: org.orgId });
  }
}
