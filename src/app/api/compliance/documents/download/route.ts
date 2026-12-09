import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { getDocumentUrl, isOrgNamespacedKey } from "@/lib/storage";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";

// Read side of compliance version files. GET ?versionId= resolves the
// version's stored file, org-scoped inside withOrg, then 302-redirects to a
// short-lived presigned URL. admin|dispatcher|accountant|readonly (C2/L2-F2
// — a driver-role web session must not download every co-worker's MVR/PSP/
// Clearinghouse query file); keyed on ComplianceDocVersion.fileKey and the
// "compliance-docs" namespace.

export async function GET(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher", "accountant", "readonly"]);
  if (org instanceof NextResponse) return org;
  try {
    const versionId = new URL(request.url).searchParams.get("versionId");
    if (!versionId) return NextResponse.json({ error: "versionId required" }, { status: 400 });

    const version = await withOrg(org.orgId, (tx) =>
      tx.complianceDocVersion.findFirst({
        where: { id: versionId, orgId: org.orgId },
        select: { fileKey: true },
      })
    );
    // No row (not theirs / gone) or no attached file → 404, not a broken redirect.
    if (!version || !version.fileKey) {
      return NextResponse.json({ error: "No file for this version" }, { status: 404 });
    }
    // Defense in depth (audit #1). The row is org-scoped, but the POINTER is
    // not: a key outside this org's compliance-docs namespace means a version
    // was repointed at another org's object OR a data-integrity fault — a 404
    // the caller sees, plus a captureError alarm.
    if (!isOrgNamespacedKey(version.fileKey, org.orgId, "compliance-docs")) {
      captureError(new Error("compliance version fileKey outside org namespace"), {
        scope: "api.compliance.documents.download.namespace",
        extra: { orgId: org.orgId, versionId },
      });
      return NextResponse.json({ error: "No file for this version" }, { status: 404 });
    }
    const url = await getDocumentUrl(version.fileKey);
    return NextResponse.redirect(url, 302);
  } catch (error) {
    captureError(error, { scope: "api.compliance.documents.download", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to open file" }, { status: 500 });
  }
}
