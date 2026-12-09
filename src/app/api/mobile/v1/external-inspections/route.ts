import { NextRequest, NextResponse } from "next/server";
import { requireMobileContext } from "@/lib/mobile/context";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { externalInspectionTasks } from "@/lib/external-inspection/query-server";

export async function GET(request: NextRequest) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  const cursor = request.nextUrl.searchParams.get("cursor") ?? undefined;
  const loadId = request.nextUrl.searchParams.get("loadId") ?? undefined;
  if ((cursor?.length ?? 0) > 191 || (loadId?.length ?? 0) > 191) {
    return NextResponse.json({ error: "Invalid inspection task reference." }, { status: 400 });
  }
  try {
    return NextResponse.json(await withOrg(actor.orgId, (tx) => externalInspectionTasks(tx, actor, { cursor, loadId })));
  } catch (error) {
    captureError(error, { scope: "api.mobile.external-inspections.GET" });
    return NextResponse.json({ error: "Inspection follow-up could not be loaded." }, { status: 500 });
  }
}
