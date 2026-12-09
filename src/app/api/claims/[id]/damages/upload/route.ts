import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { createDocumentKey, deleteDocument, getDocumentUrl, isOrgNamespacedKey, isStorageConfigured, putDocument } from "@/lib/storage";
import { sha256Hex } from "@/lib/content-hash";
import {
  createStorageCleanupIntentInTx,
  createStorageWriteIntent,
  resolveStorageWriteIntentInTx,
} from "@/lib/storage-write-intent";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import { attachRepairInvoice } from "@/lib/claims/claim-evidence";
import { refusalResponse } from "@/lib/claims/claim-refusal";
import { CLAIM_LIST_ROLES, CLAIM_WRITE_ROLES, actorFrom, claimErrorResponse } from "@/lib/claims/claim-route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Repair-invoice upload for one linked mark (spec §5.3/§6). Mirrors the
// compliance upload route: this route OWNS the storage key (audit #1) — it
// mints it server-side under documents/claims/<org>/YYYY/MM. The exact key's
// durable PUT intent commits before storage I/O. The pointer write, replacement
// cleanup intent and PUT-intent resolution then commit in one withOrg tx. Once
// that receipt transaction is dispatched, an exception may be a lost COMMIT
// acknowledgement, so only the receipt-aware stale sweep may delete the key.
// putDocument stays OUTSIDE withOrg (no storage I/O under the row locks).
const ALLOWED_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/heic"];
const MAX_BYTES = 10 * 1024 * 1024;

async function compensate(fileKey: string, orgId: string): Promise<void> {
  await deleteDocument(fileKey).catch((e) =>
    captureError(e, { scope: "api.claims.damages.upload.compensate", extra: { orgId, fileKey } })
  );
}

/** POST multipart {file, damageId, expectedVersion} → `{ link, claim: { version } }`. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole(CLAIM_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  if (!isStorageConfigured()) {
    return NextResponse.json(
      { error: "File storage isn't configured. Ask an admin to enable document uploads." },
      { status: 503 }
    );
  }
  let fileKey: string | null = null;
  let putDispatched = false;
  let receiptTransactionDispatched = false;
  try {
    const { id } = await params;
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const damageId = formData.get("damageId");
    const expectedVersionRaw = formData.get("expectedVersion");
    if (
      typeof expectedVersionRaw !== "string" ||
      expectedVersionRaw.trim() === ""
    ) {
      return NextResponse.json({ error: "expectedVersion required" }, { status: 400 });
    }
    const expectedVersion = Number(expectedVersionRaw);
    if (!file) return NextResponse.json({ error: "No file provided" }, { status: 400 });
    if (typeof damageId !== "string" || !damageId) return NextResponse.json({ error: "damageId required" }, { status: 400 });
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
      return NextResponse.json({ error: "expectedVersion required" }, { status: 400 });
    }
    if (!ALLOWED_TYPES.includes(file.type)) {
      return NextResponse.json({ error: `Unsupported file type: ${file.type || "unknown"}` }, { status: 415 });
    }
    if (file.size > MAX_BYTES) return NextResponse.json({ error: "File too large (max 10MB)" }, { status: 413 });

    const buffer = Buffer.from(await file.arrayBuffer());
    const now = new Date();
    const datePrefix = `claims/${org.orgId}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    fileKey = createDocumentKey({ filename: file.name, datePrefix });
    if (!isOrgNamespacedKey(fileKey, org.orgId, "claims")) {
      throw new Error("Minted claim repair-invoice key outside org namespace");
    }
    await createStorageWriteIntent({
      orgId: org.orgId,
      key: fileKey,
      sha256: sha256Hex(buffer),
      surface: "claim-repair-invoice",
    });
    putDispatched = true;
    await putDocument(buffer, {
      filename: file.name,
      contentType: file.type,
      datePrefix,
      key: fileKey,
    });
    const minted = fileKey;

    receiptTransactionDispatched = true;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await attachRepairInvoice(
        tx,
        org.orgId,
        id,
        expectedVersion,
        damageId,
        minted,
        actorFrom(org, request, "POST /api/claims/[id]/damages/upload")
      );
      if (!write.ok) return write;
      const previous = write.previousRepairInvoiceFileKey;
      if (
        previous &&
        previous !== minted &&
        isOrgNamespacedKey(previous, org.orgId, "claims")
      ) {
        await createStorageCleanupIntentInTx(tx, {
          orgId: org.orgId,
          key: previous,
          surface: "claim-repair-invoice",
        });
      }
      await resolveStorageWriteIntentInTx(
        tx,
        org.orgId,
        minted,
        "claim-repair-invoice"
      );
      return write;
    });
    if (!result.ok) {
      await compensate(minted, org.orgId);
      return refusalResponse(result.refusal);
    }
    const previous = result.previousRepairInvoiceFileKey;
    if (
      previous &&
      previous !== minted &&
      !isOrgNamespacedKey(previous, org.orgId, "claims")
    ) {
      captureError(new Error("claim previous repairInvoiceFileKey outside org namespace"), {
        scope: "api.claims.damages.upload.replace.namespace",
        extra: { orgId: org.orgId, claimId: id, damageId },
      });
    }
    return NextResponse.json({ link: result.link, claim: { version: result.version } });
  } catch (error) {
    // Before the receipt transaction starts, no database pointer can name the
    // new object, so immediate exact-key cleanup is safe. After dispatch, the
    // throw may be a lost COMMIT acknowledgement; the durable reconciler must
    // decide from the authoritative ClaimDamageLink receipt instead.
    if (fileKey && putDispatched && !receiptTransactionDispatched) {
      await compensate(fileKey, org.orgId);
    }
    return claimErrorResponse(error, "api.claims.damages.upload.POST");
  }
}

/** GET ?damageId= → 302 to a short-lived presigned URL for the link's invoice.
 *  Row-scope ≠ pointer-scope: the key is re-checked against THIS org's
 *  `documents/claims/<org>/` namespace before any URL is minted (audit #1). */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole(CLAIM_LIST_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const damageId = new URL(request.url).searchParams.get("damageId");
    if (!damageId) return NextResponse.json({ error: "damageId required" }, { status: 400 });
    const link = await withOrg(org.orgId, (tx) =>
      tx.claimDamageLink.findFirst({ where: { orgId: org.orgId, claimId: id, damageId }, select: { repairInvoiceFileKey: true } })
    );
    const fileKey = link?.repairInvoiceFileKey ?? null;
    if (!fileKey) return NextResponse.json({ error: "No invoice for this mark" }, { status: 404 });
    if (!isOrgNamespacedKey(fileKey, org.orgId, "claims")) {
      captureError(new Error("claim repairInvoiceFileKey outside org namespace"), {
        scope: "api.claims.damages.upload.namespace",
        extra: { orgId: org.orgId, claimId: id, damageId },
      });
      return NextResponse.json({ error: "No invoice for this mark" }, { status: 404 });
    }
    return NextResponse.redirect(await getDocumentUrl(fileKey), 302);
  } catch (error) {
    return claimErrorResponse(error, "api.claims.damages.upload.GET");
  }
}
