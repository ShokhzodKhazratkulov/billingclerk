import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { WORK_ORDER_WRITE_ROLES, workOrderErrorResponse, workOrderJsonBody } from "@/lib/maintenance/route-support";
import { scheduleServiceSchema } from "@/lib/maintenance/schedules-validation";
import { markScheduleServiced } from "@/lib/maintenance/schedules-write";
import { requireFleetAssetWritesEnabledTx } from "@/lib/trips/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/maintenance/schedules/[id]/service — "Mark serviced" by hand:
 *  `{ servicedOn, odometer? }` becomes the new baseline (no work order). */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole(WORK_ORDER_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const body = await workOrderJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(scheduleServiceSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      await requireFleetAssetWritesEnabledTx(tx, org.orgId);
      const write = await markScheduleServiced(tx, org.orgId, id, parsed);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: "maintenance.schedule.serviced",
          entityType: "MaintenanceSchedule",
          entityId: id,
          changes: { before: write.before, after: parsed },
          route: "POST /api/maintenance/schedules/[id]/service",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return NextResponse.json({ error: result.refusal.code, ...result.refusal.detail }, { status: result.refusal.status });
    return NextResponse.json({ schedule: result.schedule });
  } catch (error) {
    return workOrderErrorResponse(error, "api.maintenance.schedule.service.POST", { orgId: org.orgId });
  }
}
