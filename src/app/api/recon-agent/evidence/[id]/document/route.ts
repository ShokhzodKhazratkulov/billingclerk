/** Open the archived source behind one PaymentEvidence row. The evidence id is
 * the only client input; document id and object key are resolved org-scoped. */
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { getDocumentUrl, isOrgNamespacedKey } from "@/lib/storage";

export const runtime = "nodejs";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;

  const { id } = await params;
  if (!id) {
    return NextResponse.json({ error: "evidence id required" }, { status: 400 });
  }

  try {
    const document = await withOrg(org.orgId, async (tx) => {
      const evidence = await tx.paymentEvidence.findFirst({
        where: { orgId: org.orgId, id },
        select: { sourceDocumentId: true },
      });
      if (!evidence?.sourceDocumentId) return null;
      return tx.document.findFirst({
        where: { orgId: org.orgId, id: evidence.sourceDocumentId },
        select: { key: true },
      });
    });
    if (!document?.key) {
      return NextResponse.json({ error: "Original document not found" }, { status: 404 });
    }
    if (!isOrgNamespacedKey(document.key, org.orgId)) {
      captureError(new Error("evidence document key out of org namespace"), {
        scope: "api.recon-agent.evidence.document.namespace",
        extra: { orgId: org.orgId, evidenceId: id },
      });
      return NextResponse.json({ error: "Original document not found" }, { status: 404 });
    }
    return NextResponse.redirect(await getDocumentUrl(document.key, 300), 302);
  } catch (error) {
    captureError(error, {
      scope: "api.recon-agent.evidence.document",
      extra: { evidenceId: id },
    });
    return NextResponse.json({ error: "Failed to open original document" }, { status: 500 });
  }
}
