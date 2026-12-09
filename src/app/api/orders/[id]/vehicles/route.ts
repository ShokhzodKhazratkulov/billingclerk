import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { captureError } from "@/lib/observe";
import { isFkViolation } from "@/lib/prisma-errors";
import { replaceLoadVehiclesTx } from "@/lib/p6/vehicle-writer";
import { requireRole } from "@/lib/require-role";
import { parseOr400, vehicleCollectionUpdateSchema } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return actor;
  const { id: orderId } = await params;
  try {
    const body = parseOr400(vehicleCollectionUpdateSchema, await request.json());
    if (body instanceof NextResponse) return body;
    const result = await withOrg(actor.orgId, (tx) =>
      replaceLoadVehiclesTx(tx, actor, {
        orderId,
        loadId: body.loadId,
        expectedOrderUpdatedAt: new Date(body.expectedOrderUpdatedAt),
        vehicles: body.vehicles,
        reason: body.reason,
        route: "PUT /api/orders/[id]/vehicles",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      })
    );
    if (!result.ok) {
      const status = result.reason === "NOT_FOUND" ? 404 : 409;
      const error = {
        NOT_FOUND: "Order or Load not found",
        STALE: "This order changed elsewhere. Refresh before saving vehicles.",
        PROTECTED_REMOVAL: "A vehicle with signed, invoiced, or settlement evidence cannot be removed.",
        REASON_REQUIRED: "A correction reason is required because this vehicle has protected evidence.",
        ORDER_VEHICLE_LIMIT: "An Order cannot contain more than 12 active Vehicles.",
        DUPLICATE_VIN: "This VIN is already used by another vehicle in this order, including split loads.",
        ROLLOUT_PAUSED: "Vehicle editing is paused briefly while the safe rollout finishes.",
      }[result.reason];
      return NextResponse.json({ error, code: result.reason }, { status });
    }
    return NextResponse.json(result);
  } catch (error) {
    // SAF-4a (R1-F1, C-28): Claim.vehicleId / ClaimDamageLink.vehicleId are
    // status-blind RESTRICT FKs. hasProtectedEvidence counts claims and refuses
    // first (PROTECTED_REMOVAL); this is the raw backstop — a typed 409, never
    // an opaque 500 — for any path that reaches the FK.
    if (isFkViolation(error)) {
      return NextResponse.json(
        { error: "A vehicle on this order is cited by a claim and cannot be removed. Void the claim first.", code: "vehicle_cited_by_claim" },
        { status: 409 }
      );
    }
    captureError(error, { scope: "api.orders.vehicles.PUT" });
    return NextResponse.json({ error: "Failed to update vehicles" }, { status: 500 });
  }
}
