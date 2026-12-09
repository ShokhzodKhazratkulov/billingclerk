import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { complianceVersionCreateSchema, parseOr400 } from "@/lib/validation";
import { captureError } from "@/lib/observe";
import { isCheckViolation, isDeadlockDetected, isFkViolation, isUniqueViolation } from "@/lib/prisma-errors";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { addVersionToSlot, type ComplianceWriteRefusal } from "@/lib/compliance/write";
import { currentVersionFor, supersededOnFor } from "@/lib/compliance/doc-current";
import { isInternalCategory } from "@/lib/compliance/catalog";

// The version HISTORY of one already-known slot. GET
// admin|dispatcher|accountant|readonly (C2/L2-F2); POST (supersede-and-add,
// metadata-only) admin|dispatcher — addVersionToSlot (G5/L5-F7) locks the
// SAME slot this route was called with, rather than re-resolving by
// (subject, category), so a race with an admin's archive cannot silently
// mint a new slot. A file-bearing add still goes through the sibling upload
// route.

const REFUSAL_STATUS: Record<ComplianceWriteRefusal["code"], number> = {
  "unknown-category": 400,
  "expiry-required": 422,
  "signature-required": 422,
  "subject-not-found": 404,
  "missing-consent": 422,
  "slot-conflict": 409,
  "slot-archived": 409,
  "category-active": 409,
  "not-found": 404,
  "category-internal": 422,
};

/** GET — every version ever recorded for this slot, newest first. Audit-trail
 *  read: unlike every other compliance read, this is the ONE place a
 *  superseded row is intentionally visible, and the ONE compliance GET that
 *  deliberately does NOT filter archivedAt — it is how the slots table's
 *  read-only archived row (L4-F4/G1) still shows history. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const org = await requireRole(["admin", "dispatcher", "accountant", "readonly"]);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const result = await withOrg(org.orgId, async (tx) => {
      const doc = await tx.complianceDoc.findFirst({ where: { id, orgId: org.orgId } });
      if (!doc || isInternalCategory(doc.subjectType, doc.category)) return null;
      const versions = await tx.complianceDocVersion.findMany({
        where: { orgId: org.orgId, docId: id },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
      // R2-9/test-honesty F6: THE resolver (doc-current.ts), not a client-side
      // re-derivation of "current" from supersededAt — the drawer badges a
      // version by comparing its id to THIS answer, never by reading the
      // column itself (C-17's one-resolver rule).
      const currentVersion = await currentVersionFor(tx, org.orgId, id);
      // A1 (tree-1 follow-up X-1): stamp the DISPLAY-ONLY supersession day via
      // doc-current.ts's own supersededOnFor — this route stays outside the
      // no-inline-current-version.test.ts EXCLUDED_FILES list, so it must
      // never spell `supersededAt` itself; the projection is entirely owned
      // by the resolver module.
      return {
        doc: { ...doc, currentVersion },
        versions: versions.map((v) => ({ ...v, supersededOn: supersededOnFor(v) })),
      };
    });
    if (!result) return NextResponse.json({ error: "Document not found" }, { status: 404 });
    return NextResponse.json(result);
  } catch (error) {
    captureError(error, { scope: "api.compliance.documents.id.versions.GET" });
    return NextResponse.json({ error: "Failed to fetch version history" }, { status: 500 });
  }
}

/** POST — add a new CURRENT version to this already-known slot (metadata-only;
 *  fileKey stays null). A replacement file is a new version via the upload
 *  route, never a patch of this one. */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(complianceVersionCreateSchema, await request.json());
    if (parsed instanceof NextResponse) return parsed;
    const { id } = await params;

    const result = await withOrg(org.orgId, async (tx) => {
      const write = await addVersionToSlot(tx, org.orgId, {
        docId: id,
        fields: parsed,
        fileKey: null,
        recordedByEmail: org.email,
      });
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: "complianceDoc.createVersion",
          entityType: "ComplianceDocVersion",
          entityId: write.version.id,
          changes: {
            category: write.doc.category,
            docClass: write.doc.docClass,
            expiresOn: write.version.expiresOn,
            supersededVersionId: write.supersededVersionId,
          },
          route: "POST /api/compliance/documents/[id]/versions",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.refusal.code, ...result.refusal.detail },
        { status: REFUSAL_STATUS[result.refusal.code] ?? 400 }
      );
    }
    return NextResponse.json(result);
  } catch (error) {
    if (isFkViolation(error)) {
      return NextResponse.json({ error: "That driver or unit no longer exists" }, { status: 409 });
    }
    if (isUniqueViolation(error)) {
      return NextResponse.json({ error: "This category is already being updated — try again" }, { status: 409 });
    }
    if (isDeadlockDetected(error)) {
      return NextResponse.json({ error: "Try again" }, { status: 503 });
    }
    // H2/L5-F1 window: a promotion-window race where old code still computes
    // a docClass the (already-migrated) catalog CHECK no longer accepts.
    if (isCheckViolation(error)) {
      return NextResponse.json(
        { error: "catalog-changed", message: "The document catalog changed — reload and try again" },
        { status: 422 }
      );
    }
    captureError(error, { scope: "api.compliance.documents.id.versions.POST" });
    return NextResponse.json({ error: "Failed to add compliance version" }, { status: 500 });
  }
}
