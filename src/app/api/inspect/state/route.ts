/**
 * GET /api/inspect/state?token= — the public capture page's ONE read (eBOL v1,
 * Phase 1b). No session: the 32-byte token is the credential (proxy allowlists
 * /api/inspect/*; resolveInspectionToken is the gate).
 *
 * UNLIKE the mutation routes' uniform dead-link 404, this route returns the
 * DISCRIMINATED state on purpose — the page shows different copy for
 * invalid vs expired vs revoked (accept-invite validate-route precedent), and
 * a dead state carries zero tenant data. A resolvable link answers the full
 * InspectStateActiveVM: "done" when the link's phase is already signed
 * (read-only summary), "active" while capturing.
 */
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { resolveInspectionToken } from "@/lib/inspection";
import {
  computeInspectLinkState,
  conditionsToArray,
  INSPECTION_PHOTO_CAP,
  isPhaseSigned,
  type FrameViewValue,
  type InspectStateActiveVM,
  type InspectStateVM,
} from "@/lib/inspection-shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const token = new URL(request.url).searchParams.get("token");
    const resolved = await resolveInspectionToken(token);
    if (resolved.state !== "ok") {
      const dead: InspectStateVM = { state: resolved.state };
      return NextResponse.json(dead);
    }
    // Per-TOKEN rate limit (no org session exists on this surface).
    const rl = await checkRateLimit("inspect", resolved.tokenId);
    if (!rl.ok) return rateLimitedResponse(rl);

    const { orgId, inspectionId, phase, inspection } = resolved;
    const isPickup = phase === "Pickup";

    // Tenant reads inside withOrg (RLS) with app-layer orgId filters kept.
    const data = await withOrg(orgId, async (tx) => {
      const load = await tx.load.findFirst({
        where: { id: inspection.loadId, orgId },
        select: {
          loadNumber: true,
          vehicleInfo: true,
          vehicleColor: true,
          vehicleType: true,
          vin: true,
          origin: true,
          destination: true,
          driver: { select: { name: true } },
          assignedVehicles: {
            // Legal evidence renders the exact referenced historical Vehicle,
            // including a later voided/superseded row. Never substitute mutable
            // flat Load identity for a signed Vehicle reference.
            where: { id: inspection.vehicleId ?? "__legacy_load_inspection__" },
            select: { vehicleInfo: true, vehicleColor: true, vehicleType: true, rawVin: true },
          },
        },
      });
      const photos = await tx.inspectionPhoto.findMany({
        where: { orgId, inspectionId, phase },
        orderBy: { createdAt: "asc" },
        select: { id: true, caption: true, angle: true },
      });
      const damages = await tx.inspectionDamage.findMany({
        where: { orgId, inspectionId, phase },
        orderBy: { createdAt: "asc" },
        select: { id: true, code: true, area: true, note: true, view: true, x: true, y: true },
      });
      return { load, photos, damages };
    });
    if (!data.load) {
      // Inspection outlived its load (cascade edge) — treat as a dead link.
      const dead: InspectStateVM = { state: "invalid" };
      return NextResponse.json(dead);
    }

    // Org display name — Organization is a bootstrap table (keyed by its own
    // id, no GUC), read on bare prisma like inspection-read.ts does.
    const orgRow = await prisma.organization.findUnique({
      where: { id: orgId },
      select: { name: true },
    });

    const vehicle = data.load.assignedVehicles?.[0];
    const vm: InspectStateActiveVM = {
      // "done" = THIS link's phase is read-only: either already signed OR the
      // inspection's status can no longer sign it (C-2 — a Pickup link on a
      // Completed inspection whose pickup was skipped would 409 on every
      // mutation, so it must render read-only, not an "active" form).
      state: computeInspectLinkState(inspection, phase),
      phase,
      orgName: orgRow?.name ?? "—",
      load: {
        loadNumber: data.load.loadNumber,
        vehicleInfo: vehicle?.vehicleInfo ?? data.load.vehicleInfo,
        vehicleColor: vehicle?.vehicleColor ?? data.load.vehicleColor,
        vehicleType: vehicle?.vehicleType ?? data.load.vehicleType,
        vin: vehicle?.rawVin ?? data.load.vin,
        driverName: data.load.driver?.name ?? null,
        stopAddress: isPickup ? data.load.origin : data.load.destination,
      },
      fields: isPickup
        ? {
            odometer: inspection.pickupOdometer,
            conditions: conditionsToArray(inspection.pickupConditions),
            comments: inspection.pickupComments,
            partyName: inspection.consignorName,
            partyPhone: inspection.consignorPhone,
            keysCount: null,
            remotesCount: null,
            headrestsCount: null,
          }
        : {
            odometer: inspection.deliveryOdometer,
            conditions: conditionsToArray(inspection.deliveryConditions),
            comments: inspection.consigneeException,
            partyName: inspection.consigneeName,
            partyPhone: inspection.consigneePhone,
            keysCount: inspection.keysCount,
            remotesCount: inspection.remotesCount,
            headrestsCount: inspection.headrestsCount,
          },
      photos: data.photos,
      damages: data.damages.map((d) => ({
        ...d,
        view: (d.view as FrameViewValue | null) ?? null,
      })),
      photoCap: INSPECTION_PHOTO_CAP,
      otherPhaseSigned: isPhaseSigned(inspection, isPickup ? "Delivery" : "Pickup"),
    };
    return NextResponse.json(vm);
  } catch (error) {
    captureError(error, { scope: "api.inspect.state" });
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}
