import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { mobileCapabilitiesForRole } from "@/lib/mobile/capabilities";
import { requireMobileContext } from "@/lib/mobile/context";
import { captureError } from "@/lib/observe";
import { reopenPtiSubmission } from "@/lib/pti-submission-fence";
import { clientMutationIdSchema } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reopenSchema = z.object({ clientMutationId: clientMutationIdSchema }).strict();

/** Reopen permission is a durable fence, never a point-in-time absence read. */
export async function POST(request: NextRequest) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  if (!mobileCapabilitiesForRole(actor.role).includes("pti.submit")) {
    return NextResponse.json({ error: "You do not have permission to reopen PTI.", reason: "permission_denied" }, { status: 403 });
  }
  if (!actor.driverId) {
    return NextResponse.json({ error: "Your driver profile is not linked to this account.", reason: "no_driver_profile" }, { status: 403 });
  }
  const parsed = reopenSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "A valid submission identifier is required.", reason: "invalid_input" }, { status: 400 });
  try {
    const result = await withOrg(actor.orgId, (tx) => reopenPtiSubmission(actor, parsed.data.clientMutationId, tx));
    if (!result.ok) return NextResponse.json({ error: "Your driver profile is not linked to this account.", reason: result.reason }, { status: 403 });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    captureError(error, { scope: "api.mobile.pti.reopen.POST", extra: { orgId: actor.orgId } });
    // A timeout may follow a committed fence. Retrying returns its SAME ID;
    // until a successful response arrives the phone must keep the draft sealed.
    return NextResponse.json({ error: "Could not safely reopen this inspection. Try again.", reason: "reopen_unavailable" }, { status: 503 });
  }
}
