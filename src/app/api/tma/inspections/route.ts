/**
 * POST /api/tma/inspections {loadId, phase} — mint/rotate a capture token for the
 * driver's own load, so the Mini App can drive the EXISTING /api/inspect/* capture
 * routes with it (S2). This is the driver-side twin of the org-side mint route
 * (/api/loads/inspections POST) and reuses the same lib helpers + retry shape.
 *
 * Auth: requireTma. OWNERSHIP is server-enforced (C-2): a DRIVER must be the
 * assigned driver on the load (load.driverId === ctx.driverId) — unlike the
 * org-side route (which only checks the load is in-org and HAS a driver), the TMA
 * caller IS a driver, so we bind the check to THEM. An OWNER self-testing bypasses
 * the driver bind (org scope only).
 *
 * The token is returned to the client but NEVER logged (it's a credential). The
 * audit row uses a synthetic tma actor (tma:<telegramId>).
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireTma, tmaAuditActor } from "@/lib/require-tma";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { logAction } from "@/lib/audit";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { parseOr400, tmaInspectionCreateSchema } from "@/lib/validation";
import { getOrCreateActiveInspection, rotateInspectionToken, VehicleSelectionRequiredError } from "@/lib/inspection";
import { directInspectionExecutionScope } from "@/lib/inspection-execution-scope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const ctx = await requireTma(request);
  if (ctx instanceof NextResponse) return ctx;
  try {
    const parsed = parseOr400(tmaInspectionCreateSchema, await request.json());
    if (parsed instanceof NextResponse) return parsed;

    // The WHOLE withOrg op, so a lost active-inspection create race (getOrCreate's
    // unique violation, propagated not swallowed) can be retried on a FRESH tx
    // where the winner's row is found (mirrors the org-side mint route's F8 shape).
    const runMint = () =>
      withOrg(ctx.orgId, async (tx) => {
        // Ownership guard: driver must be the assigned driver; owner → org scope.
        const load = await tx.load.findFirst({
          where: {
            id: parsed.loadId,
            orgId: ctx.orgId,
            ...(ctx.driverId ? { driverId: ctx.driverId } : {}),
          },
          select: { id: true, driverId: true },
        });
        if (!load) return null;
        if (!load.driverId) return "no_driver" as const;
        const inspection = await getOrCreateActiveInspection(ctx.orgId, parsed.loadId, tx, parsed.vehicleId);
        if (!inspection.vehicleId) throw new VehicleSelectionRequiredError();
        const token = await rotateInspectionToken(
          ctx.orgId,
          inspection.id,
          parsed.phase,
          directInspectionExecutionScope({
            driverId: load.driverId,
            loadId: parsed.loadId,
            vehicleId: inspection.vehicleId,
          }),
          tx
        );
        await logAction(
          tmaAuditActor(ctx),
          {
            action: "loadInspection.link",
            entityType: "LoadInspection",
            entityId: inspection.id,
            changes: { loadId: parsed.loadId, phase: parsed.phase, via: "tma" },
            route: "POST /api/tma/inspections",
            ip: clientIp(request),
            userAgent: request.headers.get("user-agent") ?? undefined,
          },
          tx
        );
        return { inspectionId: inspection.id, token: token.token };
      });

    let result: Awaited<ReturnType<typeof runMint>>;
    try {
      result = await runMint();
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      result = await runMint();
    }

    if (result === null) return NextResponse.json({ error: "Load not found" }, { status: 404 });
    if (result === "no_driver") {
      return NextResponse.json(
        { error: "Assign a driver to this load before starting an inspection" },
        { status: 409 }
      );
    }
    return NextResponse.json({
      token: result.token,
      phase: parsed.phase,
      inspectionId: result.inspectionId,
    });
  } catch (error) {
    if (error instanceof VehicleSelectionRequiredError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (isUniqueViolation(error)) {
      return NextResponse.json(
        { error: "An inspection is already being created for this load. Try again." },
        { status: 409 }
      );
    }
    captureError(error, { scope: "api.tma.inspections.POST", extra: { orgId: ctx.orgId } });
    return NextResponse.json({ error: "Failed to start inspection" }, { status: 500 });
  }
}
