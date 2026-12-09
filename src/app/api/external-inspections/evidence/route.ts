import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { externalDocumentReviewInputSchema } from "@/lib/external-inspection/evidence";
import { reviewExternalDocument } from "@/lib/external-inspection/evidence-server";
import { ExternalInspectionError } from "@/lib/external-inspection/policy-server";

export async function POST(request: NextRequest) {
  const actor = await requireRole(["owner", "admin"]);
  if (actor instanceof NextResponse) return actor;
  const parsed = externalDocumentReviewInputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Review the document and its vehicle/phase coverage." }, { status: 400 });
  try {
    return NextResponse.json(await withOrg(actor.orgId, (tx) => reviewExternalDocument(tx, actor, parsed.data)));
  } catch (error) {
    if (error instanceof ExternalInspectionError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    captureError(error, { scope: "api.external-inspections.evidence.POST" });
    return NextResponse.json({ error: "Document review was not saved." }, { status: 500 });
  }
}
