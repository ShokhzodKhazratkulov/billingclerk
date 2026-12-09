import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import {
  complianceDocCreateSchema,
  complianceDocsQuerySchema,
  parseOr400,
} from "@/lib/validation";
import { captureError } from "@/lib/observe";
import { isCheckViolation, isDeadlockDetected, isFkViolation, isUniqueViolation } from "@/lib/prisma-errors";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { listSlotsWithCurrentVersion } from "@/lib/compliance/doc-current";
import { upsertSlotAndVersion, type ComplianceWriteRefusal } from "@/lib/compliance/write";
import { isInternalCategory } from "@/lib/compliance/catalog";
import type { ComplianceSubject } from "@/lib/compliance/subject";

// Compliance slots (§4.1). GET admin|dispatcher|accountant|readonly (C2/L2-F2
// — a driver-role web session gets nothing here); POST (metadata-only
// version) admin|dispatcher. All DB work + the audit row share one
// withOrg(org.orgId) tx, matching the retired drivers/documents route's
// composition.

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

/** GET ?subjectType=&driverId=|truckId=|trailerId=&includeArchived= — every
 *  (active, or all with includeArchived=1 — L4-F4/G1) slot for the subject,
 *  each with its current version embedded. */
export async function GET(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher", "accountant", "readonly"]);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(
      complianceDocsQuerySchema,
      Object.fromEntries(new URL(request.url).searchParams)
    );
    if (parsed instanceof NextResponse) return parsed;

    const subject = subjectFrom(parsed);
    const slots = await withOrg(org.orgId, (tx) =>
      listSlotsWithCurrentVersion(tx, org.orgId, subject, { includeArchived: parsed.includeArchived })
    );
    // AccidentReport is an internal evidence slot owned by the accident
    // surface. Hide it from both the active and includeArchived generic reads;
    // a guessed filter/body must not turn the Company-documents API into a
    // second accident-report surface.
    return NextResponse.json(
      slots.filter((slot) => !isInternalCategory(slot.subjectType, slot.category))
    );
  } catch (error) {
    captureError(error, { scope: "api.compliance.documents.GET" });
    return NextResponse.json({ error: "Failed to fetch compliance documents" }, { status: 500 });
  }
}

/** POST — metadata-only version (fileKey: null). A file-bearing version goes
 *  through the sibling upload route, which mints the key server-side. */
export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(complianceDocCreateSchema, await request.json());
    if (parsed instanceof NextResponse) return parsed;

    const subject = subjectFrom(parsed);
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await upsertSlotAndVersion(tx, org.orgId, {
        subject,
        category: parsed.category,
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
          route: "POST /api/compliance/documents",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });

    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json(result);
  } catch (error) {
    // G3/L5-F4: a compliance write racing a driver/unit DELETE, a category
    // recreated mid-flight, or a deadlocked concurrent writer must surface as
    // a classified 409/503, never an opaque 500 the caller retries forever.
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
    captureError(error, { scope: "api.compliance.documents.POST" });
    return NextResponse.json({ error: "Failed to create compliance document" }, { status: 500 });
  }
}
