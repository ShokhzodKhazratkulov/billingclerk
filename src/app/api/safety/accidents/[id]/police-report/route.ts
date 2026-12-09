import { NextRequest, NextResponse } from "next/server";
import { sha256Hex } from "@/lib/content-hash";
import { validateComplianceShape } from "@/lib/compliance/write";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";
import {
  createDocumentKey,
  deleteDocument,
  isOrgNamespacedKey,
  isStorageConfigured,
  putDocument,
} from "@/lib/storage";
import { createStorageWriteIntent } from "@/lib/storage-write-intent";
import {
  DOCUMENT_UPLOAD_ALLOWED_TYPES,
  DOCUMENT_UPLOAD_MAX_BYTES,
} from "@/lib/upload-limits";
import { withOrg } from "@/lib/with-org";
import { readAccident } from "@/lib/accidents/read";
import { seedClaimSchema } from "@/lib/accidents/validation";
import { attachPoliceReport } from "@/lib/accidents/write";
import {
  ACCIDENT_WRITE_ROLES,
  accidentActorFrom,
  accidentErrorResponse,
} from "../../route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
type TypedRefusal = {
  code: string;
  status: number;
  detail?: Record<string, unknown>;
};

const MAX_FILENAME_CHARS = 300;

function typedRefusalResponse(refusal: TypedRefusal): NextResponse {
  return NextResponse.json(
    { error: refusal.code, ...refusal.detail },
    { status: refusal.status }
  );
}

async function compensate(fileKey: string, orgId: string): Promise<void> {
  await deleteDocument(fileKey).catch((error) =>
    captureError(error, {
      scope: "api.safety.accidents.police-report.compensate",
      extra: { orgId, fileKey },
    })
  );
}

/** POST multipart {file, expectedVersion}. The exact server-minted key gets a
 * durable intent before PUT. The ComplianceDocVersion receipt, Accident
 * pointer and intent resolution then commit atomically inside the writer. */
export async function POST(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(ACCIDENT_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  if (!isStorageConfigured()) {
    return NextResponse.json(
      {
        error:
          "File storage isn't configured. Ask an admin to enable document uploads.",
      },
      { status: 503 }
    );
  }

  let fileKey: string | null = null;
  let putDispatched = false;
  let receiptTransactionDispatched = false;
  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const expectedVersionRaw = formData.get("expectedVersion");
    if (!file) {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }
    if (
      typeof expectedVersionRaw !== "string" ||
      !/^(0|[1-9]\d*)$/.test(expectedVersionRaw)
    ) {
      return NextResponse.json(
        { error: "expectedVersion required" },
        { status: 400 }
      );
    }
    const parsedVersion = seedClaimSchema.safeParse({
      expectedVersion: Number(expectedVersionRaw),
    });
    if (!parsedVersion.success) {
      return NextResponse.json(
        { error: "expectedVersion required" },
        { status: 400 }
      );
    }
    const expectedVersion = parsedVersion.data.expectedVersion;
    if (
      !(DOCUMENT_UPLOAD_ALLOWED_TYPES as readonly string[]).includes(file.type)
    ) {
      return NextResponse.json(
        { error: `Unsupported file type: ${file.type || "unknown"}` },
        { status: 400 }
      );
    }
    if (file.size > DOCUMENT_UPLOAD_MAX_BYTES) {
      return NextResponse.json(
        { error: "File too large (max 10MB)" },
        { status: 400 }
      );
    }
    const filenameLength = Array.from(file.name).length;
    if (filenameLength === 0) {
      return NextResponse.json(
        { error: "filename-required" },
        { status: 400 }
      );
    }
    if (filenameLength > MAX_FILENAME_CHARS) {
      return NextResponse.json(
        { error: "filename-too-long", max: MAX_FILENAME_CHARS },
        { status: 400 }
      );
    }

    // Catalog + Filing date-shape validation is pure and must happen before
    // the durable intent or the first external storage byte.
    const shape = validateComplianceShape("Org", "AccidentReport", {}, {
      allowInternal: true,
    });
    if (!shape.ok) return typedRefusalResponse(shape.refusal);

    const { id } = await params;
    const buffer = Buffer.from(await file.arrayBuffer());
    const now = new Date();
    const datePrefix = `compliance-docs/${org.orgId}/${now.getUTCFullYear()}/${String(
      now.getUTCMonth() + 1
    ).padStart(2, "0")}`;
    fileKey = createDocumentKey({ filename: file.name, datePrefix });
    if (!isOrgNamespacedKey(fileKey, org.orgId, "compliance-docs")) {
      throw new Error("Minted accident police-report key outside org namespace");
    }
    await createStorageWriteIntent({
      orgId: org.orgId,
      key: fileKey,
      sha256: sha256Hex(buffer),
      surface: "accident-police-report",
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
      const write = await attachPoliceReport(
        tx,
        org.orgId,
        id,
        expectedVersion,
        { fileKey: mintedKey, filename: file.name },
        accidentActorFrom(
          org,
          request,
          "POST /api/safety/accidents/[id]/police-report"
        )
      );
      if (!write.ok) return write;
      const accident = await readAccident(tx, org.orgId, write.accident.id);
      if (!accident) throw new Error("updated accident projection missing");
      return { ...write, accident };
    });
    if (!result.ok) {
      await compensate(mintedKey, org.orgId);
      return typedRefusalResponse(result.refusal);
    }
    return NextResponse.json({
      accident: result.accident,
      version: result.version,
    });
  } catch (error) {
    // Once withOrg is dispatched, an exception can be a lost COMMIT
    // acknowledgement. Only the receipt-aware stale-intent sweep may decide
    // whether that object is orphaned; immediate deletion could break a live
    // Accident -> ComplianceDocVersion pointer.
    if (fileKey && putDispatched && !receiptTransactionDispatched) {
      await compensate(fileKey, org.orgId);
    }
    return accidentErrorResponse(
      error,
      "api.safety.accidents.police-report.POST",
      { orgId: org.orgId },
      { catalogCheck: true }
    );
  }
}
