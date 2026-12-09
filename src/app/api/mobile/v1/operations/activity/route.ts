import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireMobileContext } from "@/lib/mobile/context";
import { listOperationsActivity } from "@/lib/mobile/operations-activity";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  const loadId = new URL(request.url).searchParams.get("loadId")?.trim() ?? "";
  if (!loadId || loadId.length > 100) {
    return NextResponse.json({ error: "loadId is required" }, { status: 400 });
  }
  try {
    const events = await withOrg(actor.orgId, (tx) =>
      listOperationsActivity(actor, loadId, tx)
    );
    if (events === null) {
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    }
    return NextResponse.json({ events });
  } catch (error) {
    captureError(error, {
      scope: "api.mobile.operations.activity.GET",
      extra: { orgId: actor.orgId, loadId },
    });
    return NextResponse.json(
      { error: "Failed to load operations activity" },
      { status: 500 }
    );
  }
}
