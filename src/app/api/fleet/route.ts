/**
 * Fleet asset API (Trip Operations PR 1.2).
 *  - GET  /api/fleet              → active trucks + trailers for the selector
 *  - GET  /api/fleet?q=101        → filtered by unit number / VIN
 *  - POST /api/fleet              → inline-create one truck or one trailer
 *
 * THE DISPATCH SELECTOR'S ROUTE, not the workspace. FLT-9 (Wave D,
 * docs/QUICKMANAGE_SCORECARD_GAPS_2026-09-07.md §6) shipped the /fleet
 * workspace on its own routes — GET /api/fleet/units (the list with drivers,
 * defects and documents due), GET /api/fleet/summary, GET+PATCH
 * /api/fleet/[kind]/[id] and PATCH /api/fleet/[kind]/[id]/archive (the FIRST
 * writer of `archivedAt`). This route keeps the thin selector payload and
 * the inline create the dispatch drawer needs; `fleetKey` stays its one
 * cache key (C-4). The earlier "re-measure at >= 8 active units" rule was
 * retired by the owner's 2026-09-07 ruling that Fleet is a funded bet, the
 * same ruling that funded Safety (plan §0.6 decision 2).
 *
 * WHY THIS EXISTS NOW: `Trailer.nominalVehicleCapacity` is plan item P-1 and it
 * gates the entire Phase-4 capacity engine. It has no legacy source anywhere —
 * every value must be typed by a human. Until there is a form, P-1 cannot be
 * closed by anyone. This is that form's server half.
 *
 * Truck / Trailer are RLS-governed, so ALL DB work happens inside one
 * withOrg(org.orgId) transaction. Mirrors the customers route's
 * auth + withOrg + audit shape.
 */
import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireOrgSession } from "@/lib/require-auth";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { fleetCreateSchema } from "@/lib/fleet-create-schema";
import {
  FleetAssetsDisabledError,
  requireFleetAssetWritesEnabledTx,
} from "@/lib/trips/settings";

export async function GET(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  try {
    const { searchParams } = new URL(request.url);
    const q = searchParams.get("q")?.trim() ?? "";
    // `archivedAt: null` is the ONLY liveness signal — `status` carries no
    // 'Archived' member on purpose, so filtering on status here would silently
    // include retired equipment.
    const contains = q ? { contains: q, mode: "insensitive" as const } : undefined;
    const where = (extra: object) => ({
      orgId: org.orgId,
      archivedAt: null,
      ...(contains ? { OR: [{ unitNumber: contains }, { vin: contains }] } : {}),
      ...extra,
    });

    const result = await withOrg(org.orgId, async (tx) => {
      const [trucks, trailers] = await Promise.all([
        tx.truck.findMany({
          where: where({}),
          orderBy: { unitNumber: "asc" },
          select: {
            id: true,
            unitNumber: true,
            vin: true,
            make: true,
            model: true,
            year: true,
            status: true,
          },
        }),
        tx.trailer.findMany({
          where: where({}),
          orderBy: { unitNumber: "asc" },
          select: {
            id: true,
            unitNumber: true,
            vin: true,
            trailerType: true,
            nominalVehicleCapacity: true,
            enclosed: true,
            inoperableCapable: true,
            status: true,
          },
        }),
      ]);
      return { trucks, trailers };
    });
    return NextResponse.json(result);
  } catch (error) {
    captureError(error, { scope: "api.fleet.GET" });
    return NextResponse.json({ error: "Failed to fetch fleet assets" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  // C-2: enforced HERE, on the server. A hidden button is not a permission —
  // creating equipment mints the row a capacity gate will later trust.
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  try {
    const data = parseOr400(fleetCreateSchema, await request.json());
    if (data instanceof NextResponse) return data;

    const created = await withOrg(org.orgId, async (tx) => {
      await requireFleetAssetWritesEnabledTx(tx, org.orgId);
      if (data.kind === "truck") {
        const truck = await tx.truck.create({
          data: {
            orgId: org.orgId,
            unitNumber: data.unitNumber,
            vin: data.vin ?? null,
            year: data.year ?? null,
            make: data.make ?? null,
            model: data.model ?? null,
            licensePlate: data.licensePlate ?? null,
            plateState: data.plateState ?? null,
            ownershipType: data.ownershipType ?? null,
            odometer: data.odometer ?? null,
            status: data.status,
          },
          select: { id: true, unitNumber: true },
        });
        await logAction(
          org,
          {
            action: "fleet.truck.create",
            entityType: "Truck",
            entityId: truck.id,
            route: "POST /api/fleet",
            changes: { after: { unitNumber: truck.unitNumber } },
            ip: clientIp(request),
            userAgent: request.headers.get("user-agent") ?? undefined,
          },
          tx
        );
        return { kind: "truck" as const, ...truck };
      }

      const trailer = await tx.trailer.create({
        data: {
          orgId: org.orgId,
          unitNumber: data.unitNumber,
          vin: data.vin ?? null,
          year: data.year ?? null,
          make: data.make ?? null,
          model: data.model ?? null,
          licensePlate: data.licensePlate ?? null,
          plateState: data.plateState ?? null,
          trailerType: data.trailerType,
          // P-1. Required by the schema AND NOT NULL in the column, so there is
          // no path that creates a trailer the capacity engine cannot read.
          nominalVehicleCapacity: data.nominalVehicleCapacity,
          maxCargoWeightLbs: data.maxCargoWeightLbs ?? null,
          enclosed: data.enclosed,
          inoperableCapable: data.inoperableCapable,
          status: data.status,
        },
        select: { id: true, unitNumber: true, nominalVehicleCapacity: true },
      });
      await logAction(
        org,
        {
          action: "fleet.trailer.create",
          entityType: "Trailer",
          entityId: trailer.id,
          route: "POST /api/fleet",
          // Capacity is audited explicitly: it is the P-1 value the Ready gate
          // trusts, so "who set this to 7, and when" must be answerable.
          changes: {
            after: {
              unitNumber: trailer.unitNumber,
              nominalVehicleCapacity: trailer.nominalVehicleCapacity,
            },
          },
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return { kind: "trailer" as const, ...trailer };
    });

    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    if (error instanceof FleetAssetsDisabledError) {
      return NextResponse.json(
        { error: error.message, code: "FLEET_ASSETS_DISABLED" },
        { status: 403 }
      );
    }
    // The partial unique indexes are on (orgId, unitNumber) WHERE archivedAt IS
    // NULL, so this fires only against a LIVE asset. A retired unit number is
    // reusable by design, which is why those indexes are partial (C-1).
    if (isUniqueViolation(error)) {
      return NextResponse.json(
        { error: "An active asset already uses that unit number or VIN" },
        { status: 409 }
      );
    }
    captureError(error, { scope: "api.fleet.POST" });
    return NextResponse.json({ error: "Failed to create fleet asset" }, { status: 500 });
  }
}
