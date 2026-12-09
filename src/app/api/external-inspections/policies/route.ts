import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { externalInspectionPolicyInputSchema } from "@/lib/external-inspection/contract";
import { configureInspectionPolicy, inspectionPolicySettings, ExternalInspectionError } from "@/lib/external-inspection/policy-server";

export async function GET() {
  const actor = await requireRole(["owner", "admin"]);
  if (actor instanceof NextResponse) return actor;
  try {
    return NextResponse.json(await withOrg(actor.orgId, (tx) => inspectionPolicySettings(tx, actor.orgId)));
  } catch (error) {
    captureError(error, { scope: "api.external-inspections.policies.GET" });
    return NextResponse.json({ error: "Inspection settings could not be loaded." }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const actor = await requireRole(["owner", "admin"]);
  if (actor instanceof NextResponse) return actor;
  const parsed = externalInspectionPolicyInputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose a valid customer or load inspection policy." }, { status: 400 });
  try {
    return NextResponse.json(await withOrg(actor.orgId, (tx) => configureInspectionPolicy(tx, actor, parsed.data)));
  } catch (error) {
    if (error instanceof ExternalInspectionError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    captureError(error, { scope: "api.external-inspections.policies.PATCH" });
    return NextResponse.json({ error: "Inspection requirements were not saved." }, { status: 500 });
  }
}
