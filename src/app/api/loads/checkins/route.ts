/**
 * GET /api/loads/checkins?loadId= — driver GPS check-ins for one load (gap-fix
 * B: the TMA writes LoadCheckin breadcrumbs, this is the dispatcher's read).
 *
 * Read-only dispatch surface: same role trio as the loads routes. Tenant read
 * inside withOrg with the explicit orgId filter kept (defense-in-depth + RLS
 * floor). Newest first, capped — a breadcrumb trail, not a telemetry firehose.
 */
import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { parseOr400, phoneCheckinSchema } from "@/lib/validation";
import { createLoadCheckin } from "@/lib/load-checkin-server";
import { logAction } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_CHECKINS = 30;

export async function GET(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher", "accountant"]);
  if (org instanceof NextResponse) return org;
  try {
    const loadId = new URL(request.url).searchParams.get("loadId");
    if (!loadId) return NextResponse.json({ error: "loadId required" }, { status: 400 });

    const checkins = await withOrg(org.orgId, (tx) =>
      tx.loadCheckin.findMany({
        where: { orgId: org.orgId, loadId },
        orderBy: { createdAt: "desc" },
        take: MAX_CHECKINS,
        select: {
          id: true,
          lat: true,
          lng: true,
          accuracy: true,
          source: true,
          note: true,
          createdAt: true,
          driver: { select: { name: true } },
        },
      })
    );

    return NextResponse.json({
      checkins: checkins.map((c) => ({
        id: c.id,
        lat: c.lat,
        lng: c.lng,
        accuracy: c.accuracy,
        source: c.source,
        note: c.note,
        createdAt: c.createdAt,
        driverName: c.driver.name,
      })),
    });
  } catch (error) {
    captureError(error, { scope: "api.loads.checkins.GET" });
    return NextResponse.json({ error: "Failed to load check-ins" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  try {
    const body = parseOr400(phoneCheckinSchema, await request.json());
    if (body instanceof NextResponse) return body;
    const outcome = await withOrg(org.orgId, async (tx) => {
      const result = await createLoadCheckin(tx, {
        orgId: org.orgId,
        loadId: body.loadId,
        source: "phone",
        lat: null,
        lng: null,
        accuracy: null,
        note: body.note || null,
      });
      if (result.kind !== "ok") return result;
      await logAction(org, {
        action: "load.checkin.phone",
        entityType: "Load",
        entityId: body.loadId,
        changes: { via: "phone", note: body.note || null },
        route: "POST /api/loads/checkins",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx);
      return result;
    });
    if (outcome.kind === "not_found") return NextResponse.json({ error: "Load not found" }, { status: 404 });
    if (outcome.kind === "no_driver") return NextResponse.json({ error: "Assign a driver before recording a check-in" }, { status: 409 });
    if (outcome.kind === "throttled") return NextResponse.json({ error: "Checked in recently" }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    captureError(error, { scope: "api.loads.checkins.POST", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to record phone check-in" }, { status: 500 });
  }
}
