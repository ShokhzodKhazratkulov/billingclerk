import { NextRequest, NextResponse } from "next/server";
import { requireMobileContext } from "@/lib/mobile/context";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { externalInspectionAttestationInputSchema } from "@/lib/external-inspection/contract";
import { recordExternalInspectionAttestation } from "@/lib/external-inspection/attestation-server";
import { ExternalInspectionError } from "@/lib/external-inspection/policy-server";

export async function POST(request: NextRequest) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  const parsed = externalInspectionAttestationInputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Review the inspection answer, affected vehicles and location details." }, { status: 400 });
  try {
    return NextResponse.json(await withOrg(actor.orgId, (tx) => recordExternalInspectionAttestation(tx, actor, parsed.data)));
  } catch (error) {
    if (error instanceof ExternalInspectionError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    captureError(error, { scope: "api.mobile.external-inspections.attestations" });
    return NextResponse.json({ error: "The inspection answer could not be saved. It is safe to retry the same request." }, { status: 500 });
  }
}
