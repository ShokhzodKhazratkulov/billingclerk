import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { sha256Hex } from "@/lib/content-hash";
import { captureError } from "@/lib/observe";
import { requireOrgSession } from "@/lib/require-auth";
import { requireRole } from "@/lib/require-role";
import {
  createDocumentKey,
  deleteDocument,
  getDocumentUrl,
  isStorageConfigured,
  putDocument,
} from "@/lib/storage";
import {
  createStorageCleanupIntentInTx,
  createStorageWriteIntent,
  resolveStorageWriteIntentInTx,
} from "@/lib/storage-write-intent";
import { withOrg } from "@/lib/with-org";
import { FactorError } from "@/lib/factoring/factors";
import {
  FACTOR_STAMP_MAX_BYTES,
  FACTOR_STAMP_TYPES,
  FACTOR_WRITE_ROLES,
} from "@/lib/factoring/factor-vocabulary";
import {
  factorStampDatePrefix,
  factorStampFilename,
  factorStampValidationError,
  isFactorStampKey,
} from "@/lib/factoring/stamp";
import { setFactorStamp } from "@/lib/factoring/stamp-write";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

async function compensate(key: string, orgId: string): Promise<void> {
  await deleteDocument(key).catch((error) =>
    captureError(error, { scope: "api.factors.stamp.compensate", extra: { orgId } }),
  );
}

function factorError(error: FactorError): NextResponse {
  return NextResponse.json(
    { error: error.message, reason: error.reason },
    { status: error.reason === "not_found" ? 404 : 409 },
  );
}

export async function POST(request: NextRequest, { params }: Context) {
  const org = await requireRole([...FACTOR_WRITE_ROLES]);
  if (org instanceof NextResponse) return org;
  if (!isStorageConfigured()) {
    return NextResponse.json(
      { error: "File storage isn't configured. Ask an admin to enable document uploads." },
      { status: 503 },
    );
  }

  let fileKey: string | null = null;
  let putDispatched = false;
  let receiptTransactionDispatched = false;
  try {
    const { id } = await params;
    const factor = await withOrg(org.orgId, (tx) =>
      tx.factor.findFirst({
        where: { id, orgId: org.orgId },
        select: { id: true, archivedAt: true },
      }),
    );
    if (!factor) return NextResponse.json({ error: "Factor not found" }, { status: 404 });
    if (factor.archivedAt) {
      return NextResponse.json(
        { error: "Restore this factor before changing its NOA stamp" },
        { status: 409 },
      );
    }

    const formData = await request.formData();
    // C-6: reject any attempt to smuggle a storage capability. This route
    // accepts bytes only and mints the pointer itself.
    if (formData.has("fileKey") || formData.has("noaStampFileKey")) {
      return NextResponse.json({ error: "Storage keys are server-minted" }, { status: 400 });
    }
    const file = formData.get("file") as File | null;
    if (!file) return NextResponse.json({ error: "No file provided" }, { status: 400 });
    if (!(FACTOR_STAMP_TYPES as readonly string[]).includes(file.type)) {
      return NextResponse.json(
        { error: "NOA stamp must be a PNG or JPEG image" },
        { status: 415 },
      );
    }
    if (file.size > FACTOR_STAMP_MAX_BYTES) {
      return NextResponse.json({ error: "File too large (max 2MB)" }, { status: 413 });
    }
    const filename = factorStampFilename(file.type);
    if (!filename) return NextResponse.json({ error: "Unsupported image type" }, { status: 415 });
    const buffer = Buffer.from(await file.arrayBuffer());
    const imageError = factorStampValidationError(buffer, file.type);
    if (imageError) {
      return NextResponse.json({ error: imageError }, { status: 415 });
    }
    const datePrefix = factorStampDatePrefix(org.orgId, new Date());
    fileKey = createDocumentKey({ filename, datePrefix });
    if (!isFactorStampKey(fileKey, org.orgId)) {
      throw new Error("Minted factor stamp key outside org namespace");
    }
    await createStorageWriteIntent({
      orgId: org.orgId,
      key: fileKey,
      sha256: sha256Hex(buffer),
      surface: "factor-noa-stamp",
    });
    putDispatched = true;
    await putDocument(buffer, {
      filename,
      contentType: file.type,
      datePrefix,
      key: fileKey,
    });
    const mintedKey = fileKey;
    receiptTransactionDispatched = true;
    const result = await withOrg(org.orgId, async (tx) => {
      const written = await setFactorStamp(tx, org.orgId, id, mintedKey, {
        actor: org,
        route: "POST /api/factors/[id]/stamp",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      });
      if (
        written.previousKey &&
        written.previousKey !== mintedKey &&
        isFactorStampKey(written.previousKey, org.orgId)
      ) {
        await createStorageCleanupIntentInTx(tx, {
          orgId: org.orgId,
          key: written.previousKey,
          surface: "factor-noa-stamp",
        });
      }
      await resolveStorageWriteIntentInTx(
        tx,
        org.orgId,
        mintedKey,
        "factor-noa-stamp",
      );
      return written;
    });
    if (
      result.previousKey &&
      result.previousKey !== mintedKey &&
      !isFactorStampKey(result.previousKey, org.orgId)
    ) {
      captureError(new Error("Previous Factor.noaStampFileKey outside org namespace"), {
        scope: "api.factors.stamp.replace.namespace",
        extra: { orgId: org.orgId, factorId: id },
      });
    }
    return NextResponse.json({ factor: result.factor });
  } catch (error) {
    if (fileKey && putDispatched && !receiptTransactionDispatched) {
      await compensate(fileKey, org.orgId);
    }
    if (error instanceof FactorError) return factorError(error);
    captureError(error, { scope: "api.factors.stamp.POST", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "NOA stamp upload failed" }, { status: 500 });
  }
}

export async function GET(_request: NextRequest, { params }: Context) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const row = await withOrg(org.orgId, (tx) =>
      tx.factor.findFirst({
        where: { id, orgId: org.orgId },
        select: { noaStampFileKey: true },
      }),
    );
    const key = row?.noaStampFileKey ?? null;
    if (!key) return NextResponse.json({ error: "No NOA stamp attached" }, { status: 404 });
    if (!isFactorStampKey(key, org.orgId)) {
      captureError(new Error("Factor.noaStampFileKey outside org namespace"), {
        scope: "api.factors.stamp.GET.namespace",
        extra: { orgId: org.orgId, factorId: id },
      });
      return NextResponse.json({ error: "No NOA stamp attached" }, { status: 404 });
    }
    return NextResponse.redirect(await getDocumentUrl(key), 302);
  } catch (error) {
    captureError(error, { scope: "api.factors.stamp.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "NOA stamp unavailable" }, { status: 500 });
  }
}
