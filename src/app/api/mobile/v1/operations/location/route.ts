import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireMobileContext } from "@/lib/mobile/context";
import { locationShareCommandSchema } from "@/lib/mobile/operations-contract";
import {
  applyLocationShareCommand,
  listLocationShares,
  type LocationShareResult,
} from "@/lib/mobile/operations-location";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function failureResponse(result: Exclude<LocationShareResult, { ok: true }>) {
  switch (result.reason) {
    case "forbidden":
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    case "load_not_found":
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    case "inactive_load":
      return NextResponse.json(
        { error: "Location sharing is unavailable for a closed load." },
        { status: 409 }
      );
    case "sharing_not_active":
      return NextResponse.json(
        { error: "Start location sharing before sending a check-in." },
        { status: 409 }
      );
    case "throttled":
      return NextResponse.json(
        { error: "A location check-in was recorded recently." },
        { status: 409 }
      );
  }
}

export async function GET() {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  try {
    const shares = await withOrg(actor.orgId, (tx) =>
      listLocationShares(actor, tx)
    );
    if (shares === null) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    return NextResponse.json({ shares });
  } catch (error) {
    captureError(error, {
      scope: "api.mobile.operations.location.GET",
      extra: { orgId: actor.orgId },
    });
    return NextResponse.json(
      { error: "Failed to load location-sharing status" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  const parsed = locationShareCommandSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid location command" },
      { status: 400 }
    );
  }
  try {
    const result = await withOrg(actor.orgId, (tx) =>
      applyLocationShareCommand(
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
      scope: "api.mobile.operations.location.POST",
      extra: {
        orgId: actor.orgId,
        loadId: parsed.data.loadId,
        command: parsed.data.command,
      },
    });
    return NextResponse.json(
      { error: "Failed to update location sharing" },
      { status: 500 }
    );
  }
}
