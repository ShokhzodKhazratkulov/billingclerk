import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { WORK_ORDER_READ_ROLES, WORK_ORDER_WRITE_ROLES, workOrderErrorResponse, workOrderJsonBody } from "@/lib/maintenance/route-support";
import { listSchedules } from "@/lib/maintenance/schedules-read";
import { scheduleCreateSchema, scheduleListQuerySchema } from "@/lib/maintenance/schedules-validation";
import { createSchedule } from "@/lib/maintenance/schedules-write";
import { requireFleetAssetWritesEnabledTx } from "@/lib/trips/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/maintenance/schedules?truckId=&trailerId=&state=&includeInactive=1 —
 *  every schedule with its DERIVED status (FLT-4′), worst first. */
export async function GET(request: NextRequest) {
  const org = await requireRole(WORK_ORDER_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const query = parseOr400(scheduleListQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (query instanceof NextResponse) return query;
    const items = await withOrg(org.orgId, (tx) => listSchedules(tx, org.orgId, query));
    return NextResponse.json({ items });
  } catch (error) {
    return workOrderErrorResponse(error, "api.maintenance.schedules.GET", { orgId: org.orgId });
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(WORK_ORDER_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const body = await workOrderJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(scheduleCreateSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      await requireFleetAssetWritesEnabledTx(tx, org.orgId);
      const write = await createSchedule(tx, org.orgId, parsed);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: "maintenance.schedule.create",
          entityType: "MaintenanceSchedule",
          entityId: write.schedule.id,
          changes: { after: parsed },
          route: "POST /api/maintenance/schedules",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return NextResponse.json({ error: result.refusal.code, ...result.refusal.detail }, { status: result.refusal.status });
    return NextResponse.json({ schedule: result.schedule }, { status: 201 });
  } catch (error) {
    return workOrderErrorResponse(error, "api.maintenance.schedules.POST", { orgId: org.orgId });
  }
}
