/**
 * GET /api/inspections/document?inspectionId=<id> — the assembled BOL VM for
 * the printable inspection document (eBOL v1, Phase 1b). Clone of the invoice
 * document route: ONE shared org-scoped read (readInspectionDocument) feeds
 * both this route and anything that later emails/PDFs the BOL, so they can
 * never drift.
 *
 * C-2 guessable-URL guard lives in the read: a document renders ONLY for
 * status ∈ {PickupSigned, Completed} — a Draft (or Voided) inspection answers
 * 404 with a distinct body, exactly like the invoice "not billed yet" split.
 *
 * Office members may read it (requireOrgSession); the VM carries
 * photo/damage IDs and signature booleans only, never
 * storage keys (audit #1).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { readInspectionDocument } from "@/lib/inspection-read";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;

  const inspectionId = new URL(request.url).searchParams.get("inspectionId");
  if (!inspectionId) {
    return NextResponse.json({ error: "inspectionId required" }, { status: 400 });
  }

  try {
    const result = await readInspectionDocument(org.orgId, inspectionId);
    if (result.status === "not_found") {
      return NextResponse.json({ error: "Inspection not found" }, { status: 404 });
    }
    if (result.status === "not_ready") {
      return NextResponse.json(
        { error: "This inspection hasn't been signed yet." },
        { status: 404 }
      );
    }
    return NextResponse.json(result.vm);
  } catch (error) {
    captureError(error, { scope: "api.inspections.document.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to load inspection document" }, { status: 500 });
  }
}
