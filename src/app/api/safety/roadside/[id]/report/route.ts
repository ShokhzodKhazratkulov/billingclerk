import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { createDocumentKey, deleteDocument, getDocumentUrl, isStorageConfigured, putDocument } from "@/lib/storage";
import { captureError } from "@/lib/observe";
import { sha256Hex } from "@/lib/content-hash";
import {
  createStorageCleanupIntentInTx,
  createStorageWriteIntent,
  resolveStorageWriteIntentInTx,
} from "@/lib/storage-write-intent";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { DOCUMENT_UPLOAD_ALLOWED_TYPES, DOCUMENT_UPLOAD_MAX_BYTES } from "@/lib/upload-limits";
import { readInspectionFile } from "@/lib/roadside/read";
import { setReportFile } from "@/lib/roadside/write";
import { isRoadsideReportKey, mintRoadsideReportKeyPrefix } from "@/lib/roadside/report-file";
import { ROADSIDE_TEXT_LIMITS } from "@/lib/roadside/vocabulary";
import { refusalResponse, roadsideErrorResponse, roadsideInspectionWire } from "@/lib/roadside/route-support";

// The scanned report (ARCH-SPEC-tree2 §6 rows 10-11). POST multipart {file}
// admin|dispatcher: the key is minted SERVER-SIDE under
// documents/roadside-reports/<org>/… (C-6 — never accepted from a body);
// The exact key's durable PUT intent is minted BEFORE putDocument, which runs
// OUTSIDE withOrg (no storage I/O under the row lock). The pointer write,
// replacement-cleanup intent, and PUT-intent resolution commit together INSIDE
// it; a typed writer refusal compensates immediately. Once that receipt
// transaction is dispatched, an opaque exception is NOT proof of rollback:
// the stale-intent sweep decides from authoritative receipts and never deletes
// a possibly committed or shared scan. Previous objects are therefore deleted
// only by that receipt-aware sweep, never directly in the request path.
// There is no DELETE: the file is retention; a replacement is the only way
// to change it. GET: the four read roles, 302 to a presigned URL; 404 when
// there is no file OR the stored pointer sits outside this org's namespace
// (row-scope != pointer-scope, C-6) — the latter also raises captureError.

type Ctx = { params: Promise<{ id: string }> };

async function compensate(fileKey: string, orgId: string, scope: string): Promise<void> {
  await deleteDocument(fileKey).catch((e) => captureError(e, { scope, extra: { orgId, fileKey } }));
}

export async function POST(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(["admin", "dispatcher"]);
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
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    if (!file) return NextResponse.json({ error: "No file provided" }, { status: 400 });
    if (!(DOCUMENT_UPLOAD_ALLOWED_TYPES as readonly string[]).includes(file.type)) {
      return NextResponse.json({ error: `Unsupported file type: ${file.type || "unknown"}` }, { status: 400 });
    }
    if (file.size > DOCUMENT_UPLOAD_MAX_BYTES) {
      return NextResponse.json({ error: "File too large (max 10MB)" }, { status: 400 });
    }
    // Panel L1-F3: file.name is user-controlled; RoadsideInspection_text_check
    // bounds reportFilename to 300. Refuse here with a typed 400 BEFORE the
    // PUT — otherwise the 23514 after the PUT would be classified as the
    // misleading 409 stamp-invariant (C-26) and the object compensated.
    if (file.name.length > ROADSIDE_TEXT_LIMITS.reportFilename) {
      return NextResponse.json({ error: "filename-too-long", max: ROADSIDE_TEXT_LIMITS.reportFilename }, { status: 400 });
    }
    const { id } = await params;
    const buffer = Buffer.from(await file.arrayBuffer());
    const datePrefix = mintRoadsideReportKeyPrefix(org.orgId, new Date());
    fileKey = createDocumentKey({ filename: file.name, datePrefix });
    await createStorageWriteIntent({
      orgId: org.orgId,
      key: fileKey,
      sha256: sha256Hex(buffer),
      surface: "roadside-report",
    });
    putDispatched = true;
    await putDocument(buffer, {
      filename: file.name,
      contentType: file.type,
      datePrefix,
      key: fileKey,
    });
    const mintedKey = fileKey;
    receiptTransactionDispatched = true;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await setReportFile(tx, org.orgId, id, { fileKey: mintedKey, filename: file.name });
      if (!write.ok) return write;
      if (
        write.previousFileKey &&
        write.previousFileKey !== mintedKey &&
        isRoadsideReportKey(write.previousFileKey, org.orgId)
      ) {
        // The old pointer disappears in this transaction, so its R2 deletion
        // retry authority must commit in this transaction too. A rollback
        // preserves both the old pointer and the absence of cleanup authority.
        await createStorageCleanupIntentInTx(tx, {
          orgId: org.orgId,
          key: write.previousFileKey,
          surface: "roadside-report",
        });
      }
      await logAction(
        org,
        {
          action: "roadside.report.upload",
          entityType: "RoadsideInspection",
          entityId: id,
          changes: {
            after: { reportFilename: file.name },
            // Panel L1-F1: the replaced object is deleted after commit, so the
            // audit row is the only record of what the previous scan was.
            // Never copy the storage capability into an operator-readable
            // audit payload. Filename + replacement fact preserve the human
            // history; the key remains confined to the storage boundary.
            previous: { reportFilename: write.previousFilename },
            replaced: Boolean(write.previousFileKey),
          },
          route: "POST /api/safety/roadside/[id]/report",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      // Receipt + intent resolution are one tenant transaction. A rollback
      // keeps the exact key durable for the delayed stale-intent reconciler.
      await resolveStorageWriteIntentInTx(
        tx,
        org.orgId,
        mintedKey,
        "roadside-report"
      );
      return write;
    });
    if (!result.ok) {
      await compensate(mintedKey, org.orgId, "api.safety.roadside.report.compensate");
      return refusalResponse(result.refusal);
    }
    // The pointer itself is untrusted even though the row was tenant-scoped: a
    // corrupt/imported cross-org pointer must never become delete authority
    // over another tenant's object (C-6, row-scope != pointer-scope). A valid
    // previous key is deliberately NOT deleted here: reportFileKey is not
    // unique, so another same-org evidence row may still receipt the object.
    // The committed cleanup intent waits for the stale sweep, which checks for
    // any live receipt before dispatching its idempotent exact-key DELETE.
    const previousFileKey = result.previousFileKey;
    if (previousFileKey && previousFileKey !== mintedKey) {
      if (!isRoadsideReportKey(previousFileKey, org.orgId)) {
        captureError(new Error("roadside previous reportFileKey outside org namespace"), {
          scope: "api.safety.roadside.report.replace.namespace",
          extra: { orgId: org.orgId, inspectionId: id },
        });
      }
    }
    return NextResponse.json({
      inspection: roadsideInspectionWire(result.inspection, org.orgId),
    });
  } catch (error) {
    // Before the receipt transaction starts, no database pointer can name the
    // new object, so best-effort immediate cleanup is safe (the still-live
    // intent repeats it later if a remote PUT commits late). After dispatch,
    // the exception may be a lost COMMIT acknowledgement; immediate deletion
    // could break a committed pointer whose intent was atomically cleared.
    if (fileKey && putDispatched && !receiptTransactionDispatched) {
      await compensate(
        fileKey,
        org.orgId,
        "api.safety.roadside.report.compensate"
      );
    }
    return roadsideErrorResponse(error, "api.safety.roadside.report.POST", { orgId: org.orgId });
  }
}

export async function GET(_request: NextRequest, { params }: Ctx) {
  const org = await requireRole(["admin", "dispatcher", "accountant", "readonly"]);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const row = await withOrg(org.orgId, (tx) => readInspectionFile(tx, org.orgId, id));
    if (!row || !row.reportFileKey) {
      return NextResponse.json({ error: "No report attached" }, { status: 404 });
    }
    if (!isRoadsideReportKey(row.reportFileKey, org.orgId)) {
      captureError(new Error("roadside reportFileKey outside org namespace"), {
        scope: "api.safety.roadside.report.namespace",
        extra: { orgId: org.orgId, inspectionId: id },
      });
      return NextResponse.json({ error: "No report attached" }, { status: 404 });
    }
    const url = await getDocumentUrl(row.reportFileKey);
    return NextResponse.redirect(url, 302);
  } catch (error) {
    return roadsideErrorResponse(error, "api.safety.roadside.report.GET", { orgId: org.orgId });
  }
}
