import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { authorizePtiException, listPtiLocationReviews, ptiExceptionInputSchema } from "@/lib/pti-office-exceptions";
import { listPtiOperationReviews } from "@/lib/pti-operation-reviews";

export async function GET() {
  const actor = await requireRole(["admin"]);
  if (actor instanceof NextResponse) return actor;
  try { return NextResponse.json(await withOrg(actor.orgId, async (tx) => ({ reports: await listPtiLocationReviews(actor.orgId, tx), operations: await listPtiOperationReviews(actor.orgId, tx) }))); }
  catch (error) { captureError(error, { scope: "api.settings.pti.exceptions.GET" }); return NextResponse.json({ error: "Could not load location reviews." }, { status: 500 }); }
}
export async function POST(request: NextRequest) {
  const actor = await requireRole(["admin"]);
  if (actor instanceof NextResponse) return actor;
  const parsed = ptiExceptionInputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message }, { status: 400 });
  try {
    const exception = await withOrg(actor.orgId, (tx) => authorizePtiException(actor, parsed.data, tx));
    return exception ? NextResponse.json({ exception }) : NextResponse.json({ error: "The original report, driver or operation could not be verified. An exception cannot release an out-of-service rig." }, { status: 409 });
  } catch (error) { captureError(error, { scope: "api.settings.pti.exceptions.POST" }); return NextResponse.json({ error: "Could not authorize exception." }, { status: 500 }); }
}
