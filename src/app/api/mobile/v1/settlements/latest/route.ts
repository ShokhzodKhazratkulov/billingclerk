import { NextResponse } from "next/server";
import { readLatestDriverStatement } from "@/lib/latest-driver-statement";
import {
  mobileCapabilitiesForRole,
  type MobileCapability,
} from "@/lib/mobile/capabilities";
import { requireMobileContext } from "@/lib/mobile/context";
import { toMobileSettlementStatement } from "@/lib/mobile/settlement-contract";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OWN_STATEMENT_CAPABILITY: MobileCapability = "settlements.view.own";

export async function GET() {
  const ctx = await requireMobileContext();
  if (ctx instanceof NextResponse) return ctx;

  const capabilities = mobileCapabilitiesForRole(ctx.role);
  if (
    ctx.role !== "driver" ||
    !ctx.driverId ||
    !capabilities.includes(OWN_STATEMENT_CAPABILITY)
  ) {
    return NextResponse.json(
      { error: "Driver settlement access is required" },
      { status: 403 }
    );
  }

  try {
    const latest = await readLatestDriverStatement(ctx.orgId, ctx.driverId);
    if (latest.status === "not_found") {
      return NextResponse.json({ statement: null });
    }
    return NextResponse.json({
      statement: toMobileSettlementStatement({
        id: latest.settlementId,
        status: latest.settlementStatus,
        statement: latest.statement,
      }),
    });
  } catch (error) {
    captureError(error, {
      scope: "api.mobile.settlements.latest.GET",
      extra: { orgId: ctx.orgId },
    });
    return NextResponse.json(
      { error: "Failed to load your latest settlement" },
      { status: 500 }
    );
  }
}
