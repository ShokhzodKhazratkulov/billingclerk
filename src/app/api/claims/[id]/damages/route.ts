import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { isOrgNamespacedKey } from "@/lib/storage";
import { createStorageCleanupIntentInTx } from "@/lib/storage-write-intent";
import { linkDamages, unlinkDamage, updateLinkDetails } from "@/lib/claims/claim-evidence";
import { refusalResponse } from "@/lib/claims/claim-refusal";
import { CLAIM_WRITE_ROLES, actorFrom, claimErrorResponse } from "@/lib/claims/claim-route-support";
import { claimLinkDetailSchema, claimLinkSchema, claimUnlinkQuerySchema, optionalCents } from "@/lib/claims/claim-validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/claims/[id]/damages — link marks (ids only; the C-30 snapshot is server-side). */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole(CLAIM_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(claimLinkSchema, await request.json().catch(() => null));
    if (parsed instanceof NextResponse) return parsed;
    const { id } = await params;
    const result = await withOrg(org.orgId, (tx) =>
      linkDamages(tx, org.orgId, id, parsed.expectedVersion, parsed.damageIds, actorFrom(org, request, "POST /api/claims/[id]/damages"))
    );
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ links: result.links, claim: { version: result.version } }, { status: 201 });
  } catch (error) {
    return claimErrorResponse(error, "api.claims.damages.POST");
  }
}

/** DELETE /api/claims/[id]/damages?damageId=&expectedVersion= — unlink (editable claims only). */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole(CLAIM_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(claimUnlinkQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (parsed instanceof NextResponse) return parsed;
    const { id } = await params;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await unlinkDamage(
        tx,
        org.orgId,
        id,
        parsed.expectedVersion,
        parsed.damageId,
        actorFrom(org, request, "DELETE /api/claims/[id]/damages")
      );
      if (
        write.ok &&
        write.removedRepairInvoiceFileKey &&
        isOrgNamespacedKey(
          write.removedRepairInvoiceFileKey,
          org.orgId,
          "claims"
        )
      ) {
        await createStorageCleanupIntentInTx(tx, {
          orgId: org.orgId,
          key: write.removedRepairInvoiceFileKey,
          surface: "claim-repair-invoice",
        });
      }
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    if (
      result.removedRepairInvoiceFileKey &&
      !isOrgNamespacedKey(
        result.removedRepairInvoiceFileKey,
        org.orgId,
        "claims"
      )
    ) {
      captureError(new Error("unlinked claim repairInvoiceFileKey outside org namespace"), {
        scope: "api.claims.damages.unlink.namespace",
        extra: { orgId: org.orgId, claimId: id, damageId: parsed.damageId },
      });
    }
    return NextResponse.json({ claim: { version: result.version } });
  } catch (error) {
    return claimErrorResponse(error, "api.claims.damages.DELETE");
  }
}

/** PATCH /api/claims/[id]/damages — estimate / repair vendor on one link. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole(CLAIM_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(claimLinkDetailSchema, await request.json().catch(() => null));
    if (parsed instanceof NextResponse) return parsed;
    const { id } = await params;
    const detail = {
      ...(parsed.estimateCents !== undefined ? { estimateCents: optionalCents(parsed.estimateCents) } : {}),
      ...(parsed.repairVendor !== undefined ? { repairVendor: parsed.repairVendor } : {}),
    };
    const result = await withOrg(org.orgId, (tx) =>
      updateLinkDetails(tx, org.orgId, id, parsed.expectedVersion, parsed.damageId, detail, actorFrom(org, request, "PATCH /api/claims/[id]/damages"))
    );
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ link: result.link, claim: { version: result.version } });
  } catch (error) {
    return claimErrorResponse(error, "api.claims.damages.PATCH");
  }
}
