/**
 * POST /api/tma/checkin {loadId, lat, lng, accuracy?} — drop a GPS breadcrumb on
 * the driver's own load (S2). These are dispatcher-timeline location stamps, NOT
 * payroll truth (LoadCheckin's driver FK is Cascade, unlike Load's Restrict).
 *
 * Auth: requireTma. OWNERSHIP is server-enforced: a DRIVER must own the load
 * (findFirst {id, orgId, driverId}); an OWNER may check in on any org load.
 * Coordinates are bounded by the zod schema (valid WGS-84). A per-load THROTTLE
 * caps 1 check-in per 5 minutes (a driver doesn't need finer breadcrumbs, and it
 * stops a chatty/looping client from flooding the timeline) — enforced in-tx.
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireTma, tmaAuditActor } from "@/lib/require-tma";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { logAction } from "@/lib/audit";
import { parseOr400, tmaCheckinSchema } from "@/lib/validation";
import { notifyOperatorDriverEvent } from "@/lib/telegram/operator-driver-event";
import { createLoadCheckin } from "@/lib/load-checkin-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const ctx = await requireTma(request);
  if (ctx instanceof NextResponse) return ctx;
  try {
    const parsed = parseOr400(tmaCheckinSchema, await request.json());
    if (parsed instanceof NextResponse) return parsed;

    // An owner self-testing has no driverId, but LoadCheckin.driverId is NOT NULL.
    // Resolve the load's own driver to stamp the row for an owner; a driver stamps
    // themselves. (Owner check-ins are a self-test nicety; if the load is
    // driverless there's no driver to attribute → 409.)
    const outcome = await withOrg(ctx.orgId, async (tx) => {
      const result = await createLoadCheckin(tx, {
        orgId: ctx.orgId,
        loadId: parsed.loadId,
        requiredDriverId: ctx.driverId,
        source: "gps",
        lat: parsed.lat,
        lng: parsed.lng,
        accuracy: parsed.accuracy ?? null,
        note: null,
      });
      if (result.kind !== "ok") return result;
      await logAction(
        tmaAuditActor(ctx),
        {
          action: "load.checkin",
          entityType: "Load",
          entityId: parsed.loadId,
          changes: { via: "tma" },
          route: "POST /api/tma/checkin",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return { kind: "ok" as const };
    });

    if (outcome.kind === "not_found") {
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    }
    if (outcome.kind === "no_driver") {
      return NextResponse.json({ error: "This load has no assigned driver." }, { status: 409 });
    }
    if (outcome.kind === "throttled") {
      return NextResponse.json({ error: "Checked in recently" }, { status: 409 });
    }
    await notifyOperatorDriverEvent(ctx.orgId, parsed.loadId, "Location check-in");
    return NextResponse.json({ ok: true });
  } catch (error) {
    captureError(error, { scope: "api.tma.checkin.POST", extra: { orgId: ctx.orgId } });
    return NextResponse.json({ error: "Failed to check in" }, { status: 500 });
  }
}
