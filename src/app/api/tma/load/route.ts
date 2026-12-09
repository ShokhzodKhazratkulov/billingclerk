/**
 * GET /api/tma/load?id= — one load's full detail for the Mini App (S2).
 *
 * Auth: requireTma. OWNERSHIP is server-enforced (C-2), not display: a DRIVER
 * must own the load (findFirst {id, orgId, driverId}); an OWNER self-testing may
 * open any load in THEIR org ({id, orgId}). A miss (not theirs / cross-org / gone)
 * is a clean 404 that reveals nothing. Detail adds notes + customerName to the
 * list select, plus the active inspection's full per-phase state (status, sign
 * timestamps, photo/damage counts) and the latest check-in timestamp.
 *
 * Signature/storage keys NEVER leave here (audit #1) — only counts + timestamps.
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireTma } from "@/lib/require-tma";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ctx = await requireTma(request);
  if (ctx instanceof NextResponse) return ctx;
  try {
    const id = new URL(request.url).searchParams.get("id");
    const rawVehicleId = new URL(request.url).searchParams.get("vehicleId");
    const normalizedVehicleId = rawVehicleId?.trim() || undefined;
    if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });

    const detail = await withOrg(ctx.orgId, async (tx) => {
      // Ownership guard: driver scoped to their driverId, owner to the org only.
      const load = await tx.load.findFirst({
        where: {
          id,
          orgId: ctx.orgId,
          ...(ctx.driverId ? { driverId: ctx.driverId } : {}),
        },
        select: {
          id: true,
          loadNumber: true,
          status: true,
          origin: true,
          destination: true,
          originAddress: true,
          destinationAddress: true,
          pickupDate: true,
          deliveryDate: true,
          promisedDeliveryDate: true,
          vehicleInfo: true,
          vehicleColor: true,
          vehicleType: true,
          vin: true,
          pickupNotes: true,
          deliveryNotes: true,
          specialInstructions: true,
          customerName: true,
          delayReason: true,
          delayedAt: true,
          assignedVehicles: {
            where: { voidedAt: null },
            orderBy: { position: "asc" },
            select: { id: true, position: true, vehicleInfo: true, rawVin: true, vehicleColor: true },
          },
        },
      });
      if (!load) return null;

      // Active (non-Voided) inspection with per-phase counts.
      const resolvedVehicleId = normalizedVehicleId || (
        load.assignedVehicles.length === 1 ? load.assignedVehicles[0].id : null
      );
      const insp = await tx.loadInspection.findFirst({
        // prisma-not-ok: status is NOT NULL (default "Draft") — {not:"Voided"} drops no NULLs.
        where: { orgId: ctx.orgId, loadId: id, vehicleId: resolvedVehicleId, status: { not: "Voided" } },
        select: { id: true, status: true, pickupSignedAt: true, deliverySignedAt: true },
      });
      let inspection: {
        id: string;
        status: string;
        pickupSignedAt: Date | null;
        deliverySignedAt: Date | null;
        photoCounts: { Pickup: number; Delivery: number };
        damageCounts: { Pickup: number; Delivery: number };
      } | null = null;
      if (insp) {
        const [pPhotos, dPhotos, pDamages, dDamages] = await Promise.all([
          tx.inspectionPhoto.count({ where: { orgId: ctx.orgId, inspectionId: insp.id, phase: "Pickup" } }),
          tx.inspectionPhoto.count({ where: { orgId: ctx.orgId, inspectionId: insp.id, phase: "Delivery" } }),
          tx.inspectionDamage.count({ where: { orgId: ctx.orgId, inspectionId: insp.id, phase: "Pickup" } }),
          tx.inspectionDamage.count({ where: { orgId: ctx.orgId, inspectionId: insp.id, phase: "Delivery" } }),
        ]);
        inspection = {
          id: insp.id,
          status: insp.status,
          pickupSignedAt: insp.pickupSignedAt,
          deliverySignedAt: insp.deliverySignedAt,
          photoCounts: { Pickup: pPhotos, Delivery: dPhotos },
          damageCounts: { Pickup: pDamages, Delivery: dDamages },
        };
      }

      // Latest check-in timestamp (breadcrumb recency for the detail header).
      const latestCheckin = await tx.loadCheckin.findFirst({
        where: { orgId: ctx.orgId, loadId: id },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      });

      const { assignedVehicles, ...loadView } = load;
      return {
        load: loadView,
        vehicles: assignedVehicles,
        inspection,
        latestCheckinAt: latestCheckin?.createdAt ?? null,
      };
    });

    if (!detail) return NextResponse.json({ error: "Load not found" }, { status: 404 });
    return NextResponse.json(detail);
  } catch (error) {
    captureError(error, { scope: "api.tma.load.GET", extra: { orgId: ctx.orgId } });
    return NextResponse.json({ error: "Failed to load this load" }, { status: 500 });
  }
}
