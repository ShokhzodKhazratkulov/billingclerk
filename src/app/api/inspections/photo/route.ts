/**
 * Org-side serve route for inspection images (eBOL v1, Phase 1b) — the print
 * page's <img> sources. Clone of the driver-docs download route: org-scoped row
 * lookup inside withOrg → isOrgNamespacedKey(…, "inspections") → 302 to a
 * short-lived presigned URL. Any org member may read (business document).
 *
 * Two lookups, keyed by query shape (the VM carries IDs/booleans, never keys):
 *   GET ?id=<photoId>                    → an InspectionPhoto's image
 *   GET ?inspectionId=<id>&role=<role>   → a signature image,
 *                                          role ∈ consignor|pickupDriver|consignee
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { getDocumentUrl, isOrgNamespacedKey } from "@/lib/storage";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SIGNATURE_ROLES = ["consignor", "pickupDriver", "consignee"] as const;
type SignatureRole = (typeof SIGNATURE_ROLES)[number];

export async function GET(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  try {
    const params = new URL(request.url).searchParams;
    const id = params.get("id");
    const inspectionId = params.get("inspectionId");
    const roleRaw = params.get("role");

    let fileKey: string | null = null;
    if (id) {
      const photo = await withOrg(org.orgId, (tx) =>
        tx.inspectionPhoto.findFirst({
          where: { id, orgId: org.orgId },
          select: { fileKey: true },
        })
      );
      fileKey = photo?.fileKey ?? null;
    } else if (inspectionId && roleRaw) {
      const role: SignatureRole | undefined = SIGNATURE_ROLES.find((r) => r === roleRaw);
      if (!role) {
        return NextResponse.json(
          { error: "role must be consignor, pickupDriver, or consignee" },
          { status: 400 }
        );
      }
      const row = await withOrg(org.orgId, (tx) =>
        tx.loadInspection.findFirst({
          where: { id: inspectionId, orgId: org.orgId },
          select: {
            consignorSignatureKey: true,
            pickupDriverSignatureKey: true,
            consigneeSignatureKey: true,
          },
        })
      );
      if (row) {
        fileKey =
          role === "consignor"
            ? row.consignorSignatureKey
            : role === "pickupDriver"
              ? row.pickupDriverSignatureKey
              : row.consigneeSignatureKey;
      }
    } else {
      return NextResponse.json(
        { error: "id or inspectionId+role required" },
        { status: 400 }
      );
    }

    // No row (not theirs / gone) or no stored file → 404, not a broken redirect.
    if (!fileKey) {
      return NextResponse.json({ error: "No file for this inspection" }, { status: 404 });
    }
    // Defense in depth (audit #1): the row is org-scoped, but the POINTER is not
    // — assert the key lives in THIS org's inspections namespace before minting
    // a presigned URL. Out-of-namespace = data-integrity alarm, not a routine miss.
    if (!isOrgNamespacedKey(fileKey, org.orgId, "inspections")) {
      captureError(new Error("inspection fileKey outside org namespace"), {
        scope: "api.inspections.photo.namespace",
        extra: { orgId: org.orgId, id, inspectionId, role: roleRaw },
      });
      return NextResponse.json({ error: "No file for this inspection" }, { status: 404 });
    }
    const url = await getDocumentUrl(fileKey);
    return NextResponse.redirect(url, 302);
  } catch (error) {
    captureError(error, { scope: "api.inspections.photo.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to open file" }, { status: 500 });
  }
}
