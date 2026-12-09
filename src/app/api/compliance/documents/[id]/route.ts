import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { complianceDocArchiveSchema, parseOr400 } from "@/lib/validation";
import { captureError } from "@/lib/observe";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { archiveSlot, restoreSlot, type ComplianceArchiveResult } from "@/lib/compliance/write";
import { currentVersionFor } from "@/lib/compliance/doc-current";
import { isInternalCategory } from "@/lib/compliance/catalog";

// One compliance slot by id. GET admin|dispatcher|accountant|readonly
// (C2/L2-F2); PATCH {archived} admin only — archiving frees the category slot
// and removes the row from every compliance read (the closest thing to a
// delete this design has, §5.6); restoring is its inverse (L5-F1/G1).

/** GET — one slot with its current version, org-scoped. 404 for a cross-org id
 *  or an archived slot (archived reads as gone here — the read-only archived
 *  view goes through GET .../versions, which does not filter archivedAt). */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const org = await requireRole(["admin", "dispatcher", "accountant", "readonly"]);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const result = await withOrg(org.orgId, async (tx) => {
      const doc = await tx.complianceDoc.findFirst({
        where: { id, orgId: org.orgId, archivedAt: null },
      });
      if (!doc || isInternalCategory(doc.subjectType, doc.category)) return null;
      const currentVersion = await currentVersionFor(tx, org.orgId, doc.id);
      return { ...doc, currentVersion };
    });
    if (!result) return NextResponse.json({ error: "Document not found" }, { status: 404 });
    return NextResponse.json(result);
  } catch (error) {
    captureError(error, { scope: "api.compliance.documents.id.GET" });
    return NextResponse.json({ error: "Failed to fetch compliance document" }, { status: 500 });
  }
}

/** PATCH {archived: boolean} — archive or restore the slot. admin only
 *  (narrower than write — the closest thing to a delete/undelete this design
 *  has, §5.6/G1). */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(complianceDocArchiveSchema, await request.json().catch(() => ({})));
    if (parsed instanceof NextResponse) return parsed;
    const { id } = await params;

    const action = parsed.archived ? archiveSlot : restoreSlot;
    const actionName = parsed.archived ? "complianceDoc.archive" : "complianceDoc.restore";

    const result = await withOrg(org.orgId, async (tx) => {
      const outcome: ComplianceArchiveResult = await action(tx, org.orgId, id);
      if (!outcome.ok) return outcome;
      await logAction(
        org,
        {
          action: actionName,
          entityType: "ComplianceDoc",
          entityId: id,
          route: "PATCH /api/compliance/documents/[id]",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return outcome;
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.refusal.code, ...result.refusal.detail },
        // The writer owns the typed distinction: category-active=409,
        // category-internal=422, missing/cross-org=404.
        { status: result.refusal.status }
      );
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    captureError(error, { scope: "api.compliance.documents.id.PATCH" });
    return NextResponse.json({ error: "Failed to update compliance document" }, { status: 500 });
  }
}
