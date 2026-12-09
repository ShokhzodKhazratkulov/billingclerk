/**
 * Public inspection photos (eBOL v1, Phase 1b) — the capture page's photo grid.
 * No session: the token is the credential, resolved FIRST; dead links answer a
 * uniform 404. Phase comes from the TOKEN, never the client.
 *
 *   POST   multipart {token, file, caption?} → upload + row (cap 30, pre-sign)
 *   DELETE ?token=&id=                       → remove a photo (pre-sign only)
 *   GET    ?token=&id=                       → 302 presigned (thumbnails)
 *
 * IDOR discipline (audit #1): the client NEVER names a fileKey. This route owns
 * the storage write — putDocument mints the key under the org's inspections
 * namespace (documents/inspections/<orgId>/YYYY/MM/…, driver-docs pattern) and
 * addInspectionPhoto writes the row with it inside withOrg. The storage put
 * happens before the tx (driver-docs precedent): a guard failure after the put
 * orphans one object, which is accepted — the reverse order could mint a row
 * pointing at nothing.
 */
import { NextRequest, NextResponse } from "next/server";
import { withOrg } from "@/lib/with-org";
import { captureError, observeWarning } from "@/lib/observe";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import {
  getDocumentUrl,
  isOrgNamespacedKey,
  isStorageConfigured,
  putDocument,
} from "@/lib/storage";
import {
  addInspectionPhoto,
  isForeignKeyConflict,
  isPhaseSignedError,
  resolveInspectionToken,
} from "@/lib/inspection";
import { canSignPhase, INSPECTION_PHOTO_CAP, PHOTO_ANGLES } from "@/lib/inspection-shared";
import { clientMutationIdSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The capture page re-encodes everything to JPEG (canvas, max edge 1920) —
// jpeg/png declared after re-encode, webp tolerated for browsers that emit it.
const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_BYTES = 10 * 1024 * 1024; // 10MB
const MAX_CAPTION = 500;

/**
 * The one place a refusal on this route becomes visible. Before this, POST
 * logged only its 500s — a platform-edge 413 the server never sees was
 * invisible for the app's whole prod history, and so was every OTHER 4xx it
 * emitted, because none of them left a trace either. `reason` here is a
 * LOG-ONLY label when the JSON body carries no `reason` field (e.g. the 404
 * dead-link and 429 rate-limit paths) — it never widens what the client sees,
 * only what Vercel/Sentry can search on. NEVER pass the caption, filename,
 * token VALUE, or file contents — those are exactly what a photo route tends
 * to leak into logs.
 */
function logPhotoRefusal(
  method: "POST" | "DELETE",
  status: number,
  reason: string,
  extra?: Record<string, unknown>
): void {
  observeWarning(`[inspect.photo] ${method} refused (${status}): ${reason}`, {
    scope: `api.inspect.photo.${method}`,
    extra: { status, reason, ...extra },
  });
}

export async function POST(request: NextRequest) {
  try {
    const formData = await request.formData();
    const tokenRaw = formData.get("token");
    const resolved = await resolveInspectionToken(typeof tokenRaw === "string" ? tokenRaw : null);
    if (resolved.state !== "ok") {
      logPhotoRefusal("POST", 404, "invalid_token");
      return NextResponse.json({ error: "Invalid or expired link" }, { status: 404 });
    }
    const rl = await checkRateLimit("inspect", resolved.tokenId);
    if (!rl.ok) {
      logPhotoRefusal("POST", 429, "rate_limited", { tokenId: resolved.tokenId });
      return rateLimitedResponse(rl);
    }

    // Fail EARLY + LOUD when storage is off (driver-docs precedent): a 503 the
    // page can show, never a silent row-without-file.
    if (!isStorageConfigured()) {
      logPhotoRefusal("POST", 503, "storage_unavailable", { tokenId: resolved.tokenId });
      return NextResponse.json(
        { error: "File storage isn't configured. Contact your dispatcher." },
        { status: 503 }
      );
    }

    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) {
      logPhotoRefusal("POST", 400, "missing_file", { tokenId: resolved.tokenId });
      return NextResponse.json({ error: "No file provided", reason: "missing_file" }, { status: 400 });
    }
    if (!ALLOWED_TYPES.includes(file.type)) {
      logPhotoRefusal("POST", 400, "unsupported_type", { tokenId: resolved.tokenId });
      return NextResponse.json(
        { error: `Unsupported file type: ${file.type || "unknown"}`, reason: "unsupported_type" },
        { status: 400 }
      );
    }
    if (file.size > MAX_BYTES) {
      logPhotoRefusal("POST", 400, "file_too_large", {
        tokenId: resolved.tokenId,
        fileSizeBytes: file.size,
      });
      return NextResponse.json(
        { error: "File too large (max 10MB)", reason: "file_too_large" },
        { status: 400 }
      );
    }
    const captionRaw = formData.get("caption");
    if (typeof captionRaw === "string" && captionRaw.length > MAX_CAPTION) {
      logPhotoRefusal("POST", 400, "caption_too_long", { tokenId: resolved.tokenId });
      return NextResponse.json(
        { error: `Caption too long (max ${MAX_CAPTION} characters)` },
        { status: 400 }
      );
    }
    const caption = typeof captionRaw === "string" && captionRaw ? captionRaw : null;
    const clientMutationIdRaw = formData.get("clientMutationId");
    const parsedClientMutationId =
      typeof clientMutationIdRaw === "string"
        ? clientMutationIdSchema.safeParse(clientMutationIdRaw)
        : null;
    if (parsedClientMutationId && !parsedClientMutationId.success) {
      logPhotoRefusal("POST", 400, "invalid_client_mutation_id", { tokenId: resolved.tokenId });
      return NextResponse.json(
        { error: parsedClientMutationId.error.issues[0]?.message ?? "Invalid clientMutationId" },
        { status: 400 }
      );
    }
    const clientMutationId = parsedClientMutationId?.success
      ? parsedClientMutationId.data
      : null;

    // Guided-checklist angle (S5) — optional label; anything outside the const
    // set is a 400 (never silently stored — an unknown token would corrupt the
    // checklist's ✓ accounting and the BOL's angle captions).
    const angleRaw = formData.get("angle");
    let angle: string | null = null;
    if (typeof angleRaw === "string" && angleRaw !== "") {
      if (!(PHOTO_ANGLES as readonly string[]).includes(angleRaw)) {
        logPhotoRefusal("POST", 400, "unknown_angle", { tokenId: resolved.tokenId });
        return NextResponse.json({ error: "Unknown photo angle" }, { status: 400 });
      }
      angle = angleRaw;
    }

    // Condition capture (§7): the mark this shot is a close-up of. Server-minted
    // id, re-scoped to the token's own inspection and phase inside
    // addInspectionPhoto — presence here is a claim, not an authorization.
    const damageIdRaw = formData.get("damageId");
    const damageId =
      typeof damageIdRaw === "string" && damageIdRaw !== "" ? damageIdRaw : null;
    if (damageId !== null && damageId.length > 64) {
      logPhotoRefusal("POST", 400, "unknown_condition_mark", { tokenId: resolved.tokenId });
      return NextResponse.json({ error: "Unknown condition mark" }, { status: 400 });
    }

    if (clientMutationId) {
      const replay = await withOrg(resolved.orgId, (tx) =>
        tx.inspectionPhoto.findFirst({
          where: {
            orgId: resolved.orgId,
            inspectionId: resolved.inspectionId,
            phase: resolved.phase,
            clientMutationId,
          },
          select: { id: true, caption: true, angle: true, damageId: true },
        })
      );
      if (replay) {
        // The condition link is part of the payload, so it is part of the
        // replay comparison. Comparing the angle alone would hand back the old
        // row while the client believes its close-up link landed. A null stored
        // link is tolerated: it means the mark was removed after this photo
        // landed, and refusing the retry would strand a photo the server holds
        // behind a 409 the client can never satisfy.
        const samePayload =
          replay.angle === angle && (replay.damageId === damageId || replay.damageId === null);
        if (samePayload) return NextResponse.json({ photo: replay, replayed: true });
        logPhotoRefusal("POST", 409, "idempotency_collision", { tokenId: resolved.tokenId });
        return NextResponse.json(
          {
            error: "This client mutation ID was already used for another photo.",
            reason: "idempotency_collision",
          },
          { status: 409 }
        );
      }
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    // Key shape mirrors driver-docs exactly: documents/inspections/<orgId>/YYYY/MM/
    // <uuid>-<name> — so isOrgNamespacedKey(key, orgId, "inspections") holds at
    // every serve route.
    const now = new Date();
    const datePrefix = `inspections/${resolved.orgId}/${now.getUTCFullYear()}/${String(
      now.getUTCMonth() + 1
    ).padStart(2, "0")}`;
    const fileKey = await putDocument(buffer, {
      filename: file.name,
      contentType: file.type,
      datePrefix,
    });

    const result = await withOrg(resolved.orgId, (tx) =>
      addInspectionPhoto(
        resolved.orgId,
        resolved.inspectionId,
        resolved.phase,
        { fileKey, filename: file.name || null, caption, angle, damageId, clientMutationId },
        tx
      )
    );
    if (!result.ok) {
      if (result.reason === "idempotency_collision") {
        logPhotoRefusal("POST", 409, "idempotency_collision", { tokenId: resolved.tokenId });
        return NextResponse.json(
          {
            error: "This client mutation ID was already used for another photo.",
            reason: "idempotency_collision",
          },
          { status: 409 }
        );
      }
      if (result.reason === "cap") {
        logPhotoRefusal("POST", 409, "cap", { tokenId: resolved.tokenId });
        return NextResponse.json(
          { error: `Photo limit reached (${INSPECTION_PHOTO_CAP} per phase).`, reason: "cap" },
          { status: 409 }
        );
      }
      logPhotoRefusal("POST", 409, "phase_signed", { tokenId: resolved.tokenId });
      return NextResponse.json(
        { error: "This phase has already been signed.", reason: "phase_signed" },
        { status: 409 }
      );
    }
    // Lean echo for the grid — id/caption/angle only, NEVER the storage key.
    return NextResponse.json({
      photo: {
        id: result.photo.id,
        caption: result.photo.caption,
        angle: result.photo.angle,
        damageId: result.photo.damageId,
      },
      ...(result.replayed ? { replayed: true } : {}),
    });
  } catch (error) {
    // A concurrent sign rolled the insert back (F9) — 409, not 500.
    if (isPhaseSignedError(error)) {
      logPhotoRefusal("POST", 409, "phase_signed");
      return NextResponse.json(
        { error: "This phase has already been signed.", reason: "phase_signed" },
        { status: 409 }
      );
    }
    captureError(error, { scope: "api.inspect.photo.POST" });
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const params = new URL(request.url).searchParams;
    const resolved = await resolveInspectionToken(params.get("token"));
    if (resolved.state !== "ok") {
      return NextResponse.json({ error: "Invalid or expired link" }, { status: 404 });
    }
    const rl = await checkRateLimit("inspect", resolved.tokenId);
    if (!rl.ok) return rateLimitedResponse(rl);
    const id = params.get("id");
    if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });

    const outcome = await withOrg(resolved.orgId, async (tx) => {
      // Pre-sign guard re-read INSIDE the tx (the resolved snapshot could be
      // stale) — a signed phase's evidence is immutable (C-2).
      const row = await tx.loadInspection.findFirst({
        where: { id: resolved.inspectionId, orgId: resolved.orgId },
        select: { status: true },
      });
      if (!row || !canSignPhase(row.status, resolved.phase)) return "signed" as const;
      // Detach any condition mark anchored to this photo FIRST. The FK is
      // ON DELETE NO ACTION deliberately (SET NULL would null orgId too and
      // raise a not-null violation), so deleting an anchor photo without this
      // would turn a clean 200/404/409 route into a 500. The mark survives
      // without its context photo — losing the photo must not silently delete
      // the driver's observation.
      await tx.inspectionDamage.updateMany({
        where: {
          orgId: resolved.orgId,
          inspectionId: resolved.inspectionId,
          phase: resolved.phase,
          anchorPhotoId: id,
        },
        data: { anchorPhotoId: null },
      });
      // Scoped to the token's inspection AND phase — a Pickup link can never
      // delete a Delivery photo.
      const res = await tx.inspectionPhoto.deleteMany({
        where: { id, orgId: resolved.orgId, inspectionId: resolved.inspectionId, phase: resolved.phase },
      });
      return res.count === 0 ? ("missing" as const) : ("ok" as const);
    });
    if (outcome === "signed") {
      logPhotoRefusal("DELETE", 409, "phase_signed", { tokenId: resolved.tokenId });
      return NextResponse.json(
        { error: "This phase has already been signed.", reason: "phase_signed" },
        { status: 409 }
      );
    }
    if (outcome === "missing") {
      return NextResponse.json({ error: "Photo not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    // A condition mark created against this photo BETWEEN the unlink and the
    // delete makes the end-of-statement FK check fire. Nothing is lost — the
    // whole transaction rolls back — and the next attempt unlinks the new
    // reference too, so this is a retryable conflict, not a server fault.
    if (isForeignKeyConflict(error)) {
      logPhotoRefusal("DELETE", 409, "link_race");
      return NextResponse.json(
        {
          error: "This photo was linked while it was being removed. Try again.",
          reason: "link_race",
        },
        { status: 409 }
      );
    }
    captureError(error, { scope: "api.inspect.photo.DELETE" });
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  try {
    const params = new URL(request.url).searchParams;
    const resolved = await resolveInspectionToken(params.get("token"));
    if (resolved.state !== "ok") {
      return NextResponse.json({ error: "Invalid or expired link" }, { status: 404 });
    }
    // Thumbnails use the generous READ budget, not the mutation 'inspect' one:
    // a 30-photo flow fetching its own grid must not drain the save/upload/sign
    // budget and rate-limit itself (F3).
    const rl = await checkRateLimit("inspectRead", resolved.tokenId);
    if (!rl.ok) return rateLimitedResponse(rl);
    const id = params.get("id");
    if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });

    // The row must belong to the TOKEN's inspection — a leaked link can't be
    // used to fish other inspections' photos by id.
    const photo = await withOrg(resolved.orgId, (tx) =>
      tx.inspectionPhoto.findFirst({
        where: { id, orgId: resolved.orgId, inspectionId: resolved.inspectionId },
        select: { fileKey: true },
      })
    );
    if (!photo?.fileKey) {
      return NextResponse.json({ error: "Photo not found" }, { status: 404 });
    }
    // Pointer check before presigning (audit #1) — same alarm as the org route.
    if (!isOrgNamespacedKey(photo.fileKey, resolved.orgId, "inspections")) {
      captureError(new Error("inspection photo fileKey outside org namespace"), {
        scope: "api.inspect.photo.namespace",
        extra: { orgId: resolved.orgId, id },
      });
      return NextResponse.json({ error: "Photo not found" }, { status: 404 });
    }
    const url = await getDocumentUrl(photo.fileKey);
    return NextResponse.redirect(url, 302);
  } catch (error) {
    captureError(error, { scope: "api.inspect.photo.GET" });
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}
