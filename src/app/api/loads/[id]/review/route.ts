import { NextRequest, NextResponse } from "next/server";
import { logAction } from "@/lib/audit";
import { clientIp } from "@/lib/client-ip";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Confirm that a human reviewed the load's extracted gross rate and VIN. */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const org = await requireRole(["admin", "dispatcher", "accountant"]);
  if (org instanceof NextResponse) return org;
  const { id: loadId } = await params;
  if (!loadId) return NextResponse.json({ error: "load id required" }, { status: 400 });

  try {
    const outcome = await withOrg(org.orgId, async (tx) => {
      const load = await tx.load.findFirst({
        where: { id: loadId, orgId: org.orgId },
        select: { id: true, orderId: true, needsReview: true, vin: true, financials: { select: { grossRate: true } } },
      });
      if (!load) return null;
      if (load.orderId) {
        await tx.$queryRaw`
          SELECT id FROM "Order"
          WHERE id = ${load.orderId} AND "orgId" = ${org.orgId}
          FOR UPDATE
        `;
        await tx.$queryRaw`
          SELECT id FROM "Load"
          WHERE id = ${loadId} AND "orgId" = ${org.orgId}
          FOR UPDATE
        `;
        await tx.$queryRaw`SELECT set_config('app.p6_canonical_write', 'on', true)`;
      }

      if (load.needsReview) {
        await tx.load.updateMany({
          where: { id: loadId, orgId: org.orgId, needsReview: true },
          data: { needsReview: false },
        });
        await tx.document.updateMany({
          where: { orgId: org.orgId, loadId, needsReview: true },
          data: { needsReview: false },
        });
        if (load.orderId) {
          // We set app.p6_canonical_write='on' above, which suppresses the
          // p6_mirror_legacy_vehicles bridge trigger that would otherwise clear
          // the mirrored Vehicle rows' needsReview when the Load's clears. Mirror
          // exactly what the bridge would do: clear the reviewed-detail Vehicle
          // rows for this Load, but LEAVE 'legacy-count-placeholder' rows flagged
          // — those represent unidentified extra cars and stay under review by
          // design (D-2026-0716-1).
          await tx.vehicle.updateMany({
            where: {
              orgId: org.orgId,
              orderId: load.orderId,
              assignedLoadId: loadId,
              voidedAt: null,
              needsReview: true,
              // prisma-not-ok: Vehicle.source is a NON-nullable String — no NULL rows to drop.
              source: { not: "legacy-count-placeholder" },
            },
            data: { needsReview: false },
          });
          const [vehicleReview, loadReview, documentReview] = await Promise.all([
            tx.vehicle.count({ where: { orgId: org.orgId, orderId: load.orderId, voidedAt: null, needsReview: true } }),
            tx.load.count({ where: { orgId: org.orgId, orderId: load.orderId, needsReview: true } }),
            tx.document.count({ where: { orgId: org.orgId, load: { is: { orderId: load.orderId } }, needsReview: true } }),
          ]);
          await tx.order.update({
            where: { id: load.orderId },
            data: { needsReview: vehicleReview + loadReview + documentReview > 0 },
          });
        }
        await logAction(
          org,
          {
            action: "load.review.confirm",
            entityType: "Load",
            entityId: loadId,
            changes: {
              before: { needsReview: true },
              after: {
                needsReview: false,
                confirmedVin: load.vin,
                confirmedGrossRateCents: load.financials?.grossRate ?? null,
              },
            },
            route: "POST /api/loads/[id]/review",
            ip: clientIp(request),
            userAgent: request.headers.get("user-agent") ?? undefined,
          },
          tx
        );
      }
      return { cleared: load.needsReview };
    });

    if (!outcome) return NextResponse.json({ error: "Load not found" }, { status: 404 });
    return NextResponse.json({ ok: true, ...outcome });
  } catch (error) {
    captureError(error, { scope: "api.loads.review.POST", extra: { orgId: org.orgId, loadId } });
    return NextResponse.json({ error: "Failed to confirm review" }, { status: 500 });
  }
}
