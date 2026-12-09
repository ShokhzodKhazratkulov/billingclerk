import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { putDocument, deleteDocument, isStorageConfigured } from "@/lib/storage";
import { captureError } from "@/lib/observe";
import { isCheckViolation, isDeadlockDetected, isFkViolation, isUniqueViolation } from "@/lib/prisma-errors";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { complianceDocCreateSchema, parseOr400 } from "@/lib/validation";
import {
  upsertSlotAndVersion,
  validateComplianceShape,
  type ComplianceWriteRefusal,
} from "@/lib/compliance/write";
import type { ComplianceSubject } from "@/lib/compliance/subject";

// File-bearing compliance version upload. DELIBERATELY NOT /api/upload (that
// endpoint runs AI document parsing on every call and is per-org rate-limited;
// attaching a med card must not pay the AI tax). This route OWNS the DB write
// (audit #1): it mints the storage key server-side, org-namespaced, then calls
// the SAME upsertSlotAndVersion() the metadata-only route uses, inside one
// withOrg(org.orgId) tx. There is NO "attach a file to an existing version"
// mode (D-3): a replacement file is always a NEW version.
//
// C1/L2-F1: validateComplianceShape() (the PURE catalog+shape half of the
// writer) runs BEFORE putDocument, so an unknown category or a missing
// expiry/signature refuses before a single byte reaches R2. The remaining
// refusals (subject-not-found, missing-consent, slot-conflict) need the tx
// and so still run AFTER the PUT — those paths, and the catch block, always
// compensate with deleteDocument so a refused/failed upload never leaves an
// orphan object with no row pointing at it. putDocument stays OUTSIDE
// withOrg (no storage I/O held under the slot's FOR UPDATE).

const ALLOWED_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/heic",
];
const MAX_BYTES = 10 * 1024 * 1024; // 10MB

function subjectFrom(parsed: {
  subjectType: "Driver" | "Truck" | "Trailer" | "Org";
  driverId?: string;
  truckId?: string;
  trailerId?: string;
}): ComplianceSubject {
  if (parsed.subjectType === "Driver") return { type: "Driver", id: parsed.driverId! };
  if (parsed.subjectType === "Truck") return { type: "Truck", id: parsed.truckId! };
  if (parsed.subjectType === "Trailer") return { type: "Trailer", id: parsed.trailerId! };
  return { type: "Org" };
}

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

function refusalResponse(refusal: ComplianceWriteRefusal): NextResponse {
  return NextResponse.json(
    { error: refusal.code, ...refusal.detail },
    { status: REFUSAL_STATUS[refusal.code] ?? 400 }
  );
}

/** Best-effort compensating delete for an orphaned R2 object — logged, never
 *  thrown, so a storage hiccup during cleanup cannot mask the ORIGINAL
 *  refusal/error the caller needs to see. */
async function compensate(fileKey: string, orgId: string): Promise<void> {
  await deleteDocument(fileKey).catch((e) =>
    captureError(e, { scope: "api.compliance.documents.upload.compensate", extra: { orgId, fileKey } })
  );
}

/** POST multipart {file, subjectType, driverId|truckId|trailerId?, category,
 *  ...fields} → store under compliance-docs/<org>/<YYYY>/<MM> AND write the
 *  version row server-side. admin|dispatcher only. */
export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;

  // Fail EARLY + LOUD when storage is off: a 503 with a message the UI shows,
  // not a silent metadata-only save.
  if (!isStorageConfigured()) {
    return NextResponse.json(
      { error: "File storage isn't configured. Ask an admin to enable document uploads." },
      { status: 503 }
    );
  }

  let fileKey: string | null = null;
  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    if (!file) {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }
    if (!ALLOWED_TYPES.includes(file.type)) {
      return NextResponse.json(
        { error: `Unsupported file type: ${file.type || "unknown"}` },
        { status: 400 }
      );
    }
    if (file.size > MAX_BYTES) {
      return NextResponse.json({ error: "File too large (max 10MB)" }, { status: 400 });
    }

    const body: Record<string, unknown> = {
      subjectType: formData.get("subjectType") || undefined,
      driverId: formData.get("driverId") || undefined,
      truckId: formData.get("truckId") || undefined,
      trailerId: formData.get("trailerId") || undefined,
      category: formData.get("category") || undefined,
      issuedOn: formData.get("issuedOn") ?? undefined,
      expiresOn: formData.get("expiresOn") ?? undefined,
      signedOn: formData.get("signedOn") ?? undefined,
      documentNumber: formData.get("documentNumber") || undefined,
      issuingAuthority: formData.get("issuingAuthority") || undefined,
      cdlClass: formData.get("cdlClass") || undefined,
      cdlEndorsements: formData.getAll("cdlEndorsements").length
        ? formData.getAll("cdlEndorsements")
        : undefined,
      notes: formData.get("notes") || undefined,
      // The reference/label the user typed; fall back to the file's own name.
      filename: (formData.get("filename") as string | null) || file.name,
    };
    const parsed = parseOr400(complianceDocCreateSchema, body);
    if (parsed instanceof NextResponse) return parsed;

    // C1/L2-F1 — the PURE half of the writer, before any storage I/O.
    const shape = validateComplianceShape(parsed.subjectType, parsed.category, parsed);
    if (!shape.ok) return refusalResponse(shape.refusal);

    const buffer = Buffer.from(await file.arrayBuffer());
    const now = new Date();
    const datePrefix = `compliance-docs/${org.orgId}/${now.getUTCFullYear()}/${String(
      now.getUTCMonth() + 1
    ).padStart(2, "0")}`;
    fileKey = await putDocument(buffer, {
      filename: file.name,
      contentType: file.type,
      datePrefix,
    });

    const subject = subjectFrom(parsed);
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await upsertSlotAndVersion(tx, org.orgId, {
        subject,
        category: parsed.category,
        fields: parsed,
        fileKey,
        recordedByEmail: org.email,
      });
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: "complianceDoc.uploadVersion",
          entityType: "ComplianceDocVersion",
          entityId: write.version.id,
          changes: {
            category: write.doc.category,
            docClass: write.doc.docClass,
            expiresOn: write.version.expiresOn,
            supersededVersionId: write.supersededVersionId,
          },
          route: "POST /api/compliance/documents/upload",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });

    if (!result.ok) {
      await compensate(fileKey, org.orgId);
      return refusalResponse(result.refusal);
    }
    return NextResponse.json(result);
  } catch (error) {
    if (fileKey) await compensate(fileKey, org.orgId);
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
    // a docClass the (already-migrated) catalog CHECK no longer accepts. The
    // R2 object is already compensated above (fileKey check runs first).
    if (isCheckViolation(error)) {
      return NextResponse.json(
        { error: "catalog-changed", message: "The document catalog changed — reload and try again" },
        { status: 422 }
      );
    }
    captureError(error, { scope: "api.compliance.documents.upload", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to upload file. Try again." }, { status: 500 });
  }
}
