import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireMobileContext } from "@/lib/mobile/context";
import { readPtiReport, archivePtiReport } from "@/lib/pti-report-read";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";

type RouteContext = { params: Promise<{ id: string }> };
export async function GET(_request: NextRequest, context: RouteContext) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  if (!actor.driverId) return NextResponse.json({ error: "A driver profile is required." }, { status: 403 });
  try {
    const { id } = await context.params;
    const report = await withOrg(actor.orgId, (tx) => readPtiReport(actor, id, tx));
    return report ? NextResponse.json({ report }) : NextResponse.json({ error: "Inspection not found." }, { status: 404 });
  } catch (error) { captureError(error, { scope: "api.mobile.pti.report.GET" }); return NextResponse.json({ error: "Could not load inspection." }, { status: 500 }); }
}
export async function PATCH(request: NextRequest, context: RouteContext) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  if (!actor.driverId) return NextResponse.json({ error: "A driver profile is required." }, { status: 403 });
  const parsed = z.object({ archived: z.boolean() }).strict().safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose archive or restore." }, { status: 400 });
  try {
    const { id } = await context.params;
    const found = await withOrg(actor.orgId, (tx) => archivePtiReport(actor, id, parsed.data.archived, tx));
    return found ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Inspection not found." }, { status: 404 });
  } catch (error) { captureError(error, { scope: "api.mobile.pti.report.PATCH" }); return NextResponse.json({ error: "Could not save archive choice." }, { status: 500 }); }
}
