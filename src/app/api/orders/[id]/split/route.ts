import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { MoneyError } from "@/lib/money";
import { captureError } from "@/lib/observe";
import { splitOrderTx } from "@/lib/p6/split-order";
import { requireRole } from "@/lib/require-role";
import { orderSplitSchema, parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { TripCompensationSourceFrozenError } from "@/lib/trips/compensation-guard";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return actor;
  const { id: orderId } = await params;
  try {
    const body = parseOr400(orderSplitSchema, await request.json());
    if (body instanceof NextResponse) return body;
    const result = await withOrg(actor.orgId, (tx) => splitOrderTx(tx, actor, {
      orderId,
      ...body,
      expectedOrderUpdatedAt: new Date(body.expectedOrderUpdatedAt),
      route: "POST /api/orders/[id]/split",
      ip: clientIp(request),
      userAgent: request.headers.get("user-agent") ?? undefined,
    }));
    if (!result.ok) {
      const messages = {
        NOT_FOUND: "Order, source Load, or Order money was not found.",
        STALE: "This Order changed elsewhere. Refresh before confirming the split.",
        INVALID_VEHICLES: "Selected Vehicles are not active on the source Load.",
        ALL_VEHICLES: "A split must leave at least one Vehicle on the source Load.",
        DRIVER_NOT_FOUND: "The selected driver is not active in this organization.",
        PROTECTED_EVIDENCE: "Signed inspection or settlement evidence prevents this split.",
        ORDER_NOT_DRAFT_FINANCIAL: "An invoiced or QBO-synced Order cannot be split.",
        COMPATIBILITY_WRITER_ACTIVE: "Order splitting is paused briefly while the safe rollout finishes.",
        ALREADY_SPLIT: "This Order is already split. Additional split editing is not enabled yet.",
      };
      return NextResponse.json({ error: messages[result.reason] }, {
        status: result.reason === "NOT_FOUND" || result.reason === "DRIVER_NOT_FOUND" ? 404 : 409,
      });
    }
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof MoneyError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof TripCompensationSourceFrozenError) {
      return NextResponse.json(
        { error: error.message, code: "TRIP_COMPENSATION_FROZEN" },
        { status: 409 }
      );
    }
    captureError(error, { scope: "api.orders.split.POST" });
    return NextResponse.json({ error: "Failed to split Order" }, { status: 500 });
  }
}
