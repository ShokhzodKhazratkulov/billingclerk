import { NextResponse } from "next/server";
import { requireMobileContext } from "@/lib/mobile/context";
import { readMobileTripWork } from "@/lib/mobile/trip-work-server";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WORK_CACHE_CONTROL = "private, no-store";

function withWorkNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", WORK_CACHE_CONTROL);
  return response;
}

/**
 * One driver-owned snapshot spanning legacy Direct work and Trip-owned work.
 * Office roles use their existing operations surfaces; this route refuses them
 * instead of interpreting a missing driver id as tenant-wide access (C-6).
 */
export async function GET() {
  const ctx = await requireMobileContext();
  if (ctx instanceof NextResponse) return withWorkNoStore(ctx);

  if (ctx.role !== "driver" || !ctx.driverId) {
    return withWorkNoStore(
      NextResponse.json(
        { error: "Driver work access is required" },
        { status: 403 }
      )
    );
  }

  try {
    return withWorkNoStore(
      NextResponse.json(
        await readMobileTripWork({ orgId: ctx.orgId, driverId: ctx.driverId })
      )
    );
  } catch (error) {
    captureError(error, {
      scope: "api.mobile.work.GET",
      extra: { orgId: ctx.orgId },
    });
    return withWorkNoStore(
      NextResponse.json(
        { error: "Failed to load your current work" },
        { status: 500 }
      )
    );
  }
}
