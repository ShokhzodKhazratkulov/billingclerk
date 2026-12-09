import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireMobileContext } from "@/lib/mobile/context";
import { driverAvailabilityInputSchema } from "@/lib/mobile/operations-contract";
import {
  updateDriverAvailability,
  type AvailabilityResult,
} from "@/lib/mobile/operations-state";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function failureResponse(result: Exclude<AvailabilityResult, { ok: true }>) {
  switch (result.reason) {
    case "forbidden":
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    case "driver_required":
      return NextResponse.json(
        { error: "Select a driver." },
        { status: 400 }
      );
    case "driver_not_found":
      return NextResponse.json(
        { error: "Active driver not found" },
        { status: 404 }
      );
  }
}

export async function PATCH(request: NextRequest) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  const parsed = driverAvailabilityInputSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid availability" },
      { status: 400 }
    );
  }

  try {
    const result = await withOrg(actor.orgId, (tx) =>
      updateDriverAvailability(
        actor,
        parsed.data,
        {
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      )
    );
    return result.ok ? NextResponse.json(result) : failureResponse(result);
  } catch (error) {
    captureError(error, {
      scope: "api.mobile.operations.availability.PATCH",
      extra: { orgId: actor.orgId },
    });
    return NextResponse.json(
      { error: "Failed to update driver availability" },
      { status: 500 }
    );
  }
}
