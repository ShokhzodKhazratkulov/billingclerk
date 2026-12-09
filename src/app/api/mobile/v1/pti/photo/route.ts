/**
 * POST /api/mobile/v1/pti/photo — attach an evidence photo to a submitted
 * PTI (a specific sectionKey/itemKey, or the whole inspection when both are
 * omitted). Multipart, mirroring /api/inspect/photo's shape but AUTHENTICATED
 * (requireMobileContext) rather than token-resolved — a PTI has no public
 * capture link.
 *
 *   inspectionId, sectionKey?, itemKey?, clientMutationId?, file
 */
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { mobileCapabilitiesForRole } from "@/lib/mobile/capabilities";
import { requireMobileContext } from "@/lib/mobile/context";
import { captureError } from "@/lib/observe";
import { addPtiPhoto, PTI_PHOTO_CAP, type AddPtiPhotoResult } from "@/lib/pti-photo";
import { ptiPhotoFieldsSchema } from "@/lib/pti-validation";
import { isStorageConfigured, putDocument } from "@/lib/storage";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_BYTES = 10 * 1024 * 1024; // 10MB

function photoFailure(result: Exclude<AddPtiPhotoResult, { ok: true }>) {
  switch (result.reason) {
    case "not_found":
      return NextResponse.json({ error: "PTI inspection not found" }, { status: 404 });
    case "voided":
      return NextResponse.json({ error: "This inspection has been voided" }, { status: 409 });
    case "cap":
      return NextResponse.json(
        { error: `Photo limit reached (${PTI_PHOTO_CAP} per inspection).` },
        { status: 409 }
      );
    case "idempotency_collision":
      return NextResponse.json(
        { error: "This client mutation ID was already used for another photo." },
        { status: 409 }
      );
  }
}

export async function POST(request: NextRequest) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  if (!mobileCapabilitiesForRole(actor.role).includes("pti.submit")) {
    return NextResponse.json(
      { error: "You do not have permission to attach PTI evidence." },
      { status: 403 }
    );
  }
  if (!isStorageConfigured()) {
    return NextResponse.json(
      { error: "File storage isn't configured. Contact your dispatcher." },
      { status: 503 }
    );
  }

  try {
    const formData = await request.formData();
    const parsed = ptiPhotoFieldsSchema.safeParse({
      inspectionId: formData.get("inspectionId"),
      sectionKey: formData.get("sectionKey"),
      itemKey: formData.get("itemKey"),
      clientMutationId: formData.get("clientMutationId") || undefined,
    });
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid input" },
        { status: 400 }
      );
    }

    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) {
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

    // Pre-tx clientMutationId replay check (mirrors /api/inspect/photo — avoid
    // paying for an R2 upload on a request the DB will just no-op). Scoped to
    // the ACTOR'S OWN inspection via the relation filter — without it this
    // pre-check leaks another driver's photo metadata before the in-tx
    // ownership gate runs (review #328 F6).
    if (parsed.data.clientMutationId) {
      const replay = await withOrg(actor.orgId, (tx) =>
        tx.ptiPhoto.findFirst({
          where: {
            orgId: actor.orgId,
            inspectionId: parsed.data.inspectionId,
            clientMutationId: parsed.data.clientMutationId,
            inspection: { driverId: actor.driverId ?? "" },
          },
          select: { id: true, sectionKey: true, itemKey: true },
        })
      );
      if (replay) {
        const samePayload =
          replay.sectionKey === (parsed.data.sectionKey ?? null) &&
          replay.itemKey === (parsed.data.itemKey ?? null);
        if (samePayload) {
          return NextResponse.json({ photo: replay, replayed: true });
        }
        return NextResponse.json(
          { error: "This client mutation ID was already used for another photo." },
          { status: 409 }
        );
      }
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const now = new Date();
    const datePrefix = `pti/${actor.orgId}/${now.getUTCFullYear()}/${String(
      now.getUTCMonth() + 1
    ).padStart(2, "0")}`;
    const fileKey = await putDocument(buffer, {
      filename: file.name,
      contentType: file.type,
      datePrefix,
    });

    const result = await withOrg(actor.orgId, (tx) =>
      addPtiPhoto(
        actor,
        {
          inspectionId: parsed.data.inspectionId,
          sectionKey: parsed.data.sectionKey ?? null,
          itemKey: parsed.data.itemKey ?? null,
          clientMutationId: parsed.data.clientMutationId ?? null,
          fileKey,
        },
        tx
      )
    );

    if (!result.ok) return photoFailure(result);
    return NextResponse.json({
      photo: result.photo,
      ...(result.replayed ? { replayed: true } : {}),
    });
  } catch (error) {
    captureError(error, { scope: "api.mobile.pti.photo.POST", extra: { orgId: actor.orgId } });
    return NextResponse.json({ error: "Failed to attach photo" }, { status: 500 });
  }
}
