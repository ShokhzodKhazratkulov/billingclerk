/**
 * POST /api/mobile/v1/pti — one-shot PTI/DVIR submission. Multipart because a
 * signature capture PNG travels alongside the checklist answers (mirrors
 * /api/inspect/sign's "transition + signature file in one request" shape):
 *
 *   clientMutationId, templateId, type ("PreTrip"|"PostTrip"),
 *   truckId, trailerId?, tripId?, odometer?, startedAt, completedAt,
 *   shiftDate?, timeZone,
 *   lat?, lng?, items (JSON-stringified array of
 *     {sectionKey,itemKey,result,note?,severity?}),
 *   priorReview? (JSON {inspectionId, dispositions:[{defectId,disposition}]}),
 *   zoneTimings? (JSON array of {zoneKey,enteredAt,clearedAt}),
 *   photos? (JSON [{sectionKey,itemKey,clientMutationId,fileField}]) + files,
 *   signature (PNG file, REQUIRED, ≤2MB)
 *
 * GET /api/mobile/v1/pti?days=30 — the driver's own submission history.
 */
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { mobileCapabilitiesForRole } from "@/lib/mobile/capabilities";
import { requireMobileContext } from "@/lib/mobile/context";
import { captureError, observeWarning } from "@/lib/observe";
import type { PtiChecklistSectionDef } from "@/lib/mobile/pti-contract";
import {
  findPtiReplay,
  submitPti,
  type PtiSubmitResult,
} from "@/lib/pti";
import { isValidPtiShiftDate, ptiShiftDate } from "@/lib/pti-day";
import {
  loadPtiPriorReviewTarget,
  ptiTemplateItemKeys,
  validatePtiPriorReview,
} from "@/lib/pti-prior-review";
import { resolveSelectedPtiEquipment } from "@/lib/pti-equipment";
import { listPtiForDriver } from "@/lib/pti-queries";
import { getPtiSettings } from "@/lib/pti-settings";
import { validatePtiSubmitEvidence, type PtiStoredSubmitPhoto } from "@/lib/pti-submit-evidence";
import { PtiMultipartError, isDecodablePtiImage, readPtiSubmitForm, readPtiSubmitPhotos } from "@/lib/pti-submit-files";
import { recoverPtiSubmit } from "@/lib/pti-submit-recovery";
import {
  ptiSubmitFieldsFromForm,
  ptiSubmitSchema,
  ptiSubmitPhotosFromFormSchema,
  validatePtiItemsAgainstTemplate,
} from "@/lib/pti-validation";
import { createDocumentKey, deleteDocument, isStorageConfigured, putDocument } from "@/lib/storage";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SIGNATURE_MAX_BYTES = 2 * 1024 * 1024; // 2MB — a signature-pad PNG is tiny
const DEFAULT_HISTORY_DAYS = 30;
const MAX_HISTORY_DAYS = 180;

/**
 * EVERY REFUSAL FROM THIS ROUTE NAMES ITSELF.
 *
 * `error` is a sentence for a driver; `reason` is the machine-readable
 * discriminant the mobile client needs, and until this landed the PTI submit
 * was the only /api/mobile/v1 route that emitted none. The cost was total:
 * `refusalReason()` (apps/mobile/src/lib/api-error.ts) read null, so
 * `classifySyncFailure` could not tell a refusal that clears from one that
 * never will, wrote `blocked`, and one 4xx bricked PTI for the life of the
 * install (C-72, D-2026-0908-32).
 *
 * The `error` strings are UNCHANGED — a client reading them still behaves
 * exactly as it does today; `reason` is additive.
 */
type PtiRefusalReason =
  | "no_driver_profile"
  | "client_mutation_conflict"
  | "submission_superseded"
  | "occurrence_completed"
  | "invalid_report_context"
  | "template_not_found"
  | "equipment_not_assigned"
  | "template_equipment_mismatch"
  | "invalid_shift_date"
  | "invalid_items"
  | "invalid_prior_review"
  | "photo_required"
  | "invalid_photos"
  | "request_too_large"
  | "invalid_input"
  | "signature_required"
  | "signature_invalid_type"
  | "signature_too_large"
  | "storage_unconfigured"
  | "permission_denied"
  | "submit_failed";

function ptiRefusal(
  status: number,
  reason: PtiRefusalReason,
  error: string,
  extra: Record<string, unknown> = {}
) {
  return NextResponse.json({ error, reason, ...extra }, { status });
}

function submitFailure(result: Exclude<PtiSubmitResult, { ok: true }>) {
  switch (result.reason) {
    case "occurrence_completed":
      return ptiRefusal(409, result.reason, "This scheduled inspection is already complete. Your other signed report remains on this phone for review.", { inspectionId: result.inspectionId });
    case "invalid_report_context":
      return ptiRefusal(400, result.reason, "The additional inspection does not match an assigned loading operation or a new defect.");
    case "no_driver_profile":
      return ptiRefusal(
        403,
        "no_driver_profile",
        "Your driver profile is not linked to this account."
      );
    case "client_mutation_conflict":
      return ptiRefusal(
        409,
        "client_mutation_conflict",
        "This submission identifier was already used. Start a new inspection."
      );
    case "submission_superseded":
      return ptiRefusal(409, "submission_superseded", "This saved submission was replaced when the inspection was reopened. Use the reopened inspection and sign again.");
    case "template_not_found":
      return ptiRefusal(
        404,
        "template_not_found",
        "Checklist template not found. Refresh and try again."
      );
    case "equipment_not_assigned":
      return ptiRefusal(
        409,
        "equipment_not_assigned",
        "This equipment is no longer assigned and active. Refresh before inspecting."
      );
    case "template_equipment_mismatch":
      return ptiRefusal(
        409,
        "template_equipment_mismatch",
        "This checklist does not match the selected equipment. Refresh and try again."
      );
    case "invalid_shift_date":
      return ptiRefusal(
        400,
        "invalid_shift_date",
        "shiftDate must be the current or previous day in your time zone."
      );
    case "invalid_items":
      return ptiRefusal(
        400,
        "invalid_items",
        result.issues[0] ?? "Invalid checklist answers",
        { issues: result.issues }
      );
    case "invalid_prior_review":
      return ptiRefusal(
        400,
        "invalid_prior_review",
        result.issues[0] ?? "The last-report review does not match this inspection.",
        { issues: result.issues }
      );
    case "invalid_photos":
    case "photo_required":
      return ptiRefusal(400, result.reason, result.issues[0] ?? "Invalid photo evidence", {
        issues: result.issues,
        ...(result.reason === "photo_required" ? { missingItems: result.missingItems } : {}),
      });
  }
}

/**
 * Compensate one server-minted upload once it is known to be unreferenced.
 * Signature and evidence land before the inspection transaction; its refusal
 * or a concurrent replay otherwise leaves unused objects behind. Ambiguous
 * transaction errors first resolve ownership through recoverPtiSubmit below.
 * A stuck phone retrying the same failing submit minted one orphan signature
 * per attempt (measured 2026-09-09: five failed submits, five orphans under
 * documents/pti/org_default/2026/09/). This is a best-effort compensating
 * delete, not a guarantee — a delete that itself fails is logged and left for
 * manual/administrative cleanup rather than thrown, because the response to
 * the driver is already decided by the submit outcome, not by whether the
 * cleanup succeeded (D-2026-0909-14).
 */
async function compensateUpload(
  key: string,
  reason: string,
  orgId: string
): Promise<void> {
  try {
    await deleteDocument(key);
    observeWarning("PTI upload compensated after a non-success submit", {
      scope: "api.mobile.pti.POST",
      extra: { key, reason, orgId },
    });
  } catch (error) {
    captureError(error, {
      scope: "api.mobile.pti.POST.compensate",
      extra: { key, reason, orgId },
    });
  }
}

export async function POST(request: NextRequest) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  if (!mobileCapabilitiesForRole(actor.role).includes("pti.submit")) {
    return ptiRefusal(403, "permission_denied", "You do not have permission to submit a PTI.");
  }
  try {
    const formData = await readPtiSubmitForm(request);
    const parsed = ptiSubmitSchema.safeParse(ptiSubmitFieldsFromForm(formData));
    if (!parsed.success) {
      return ptiRefusal(400, "invalid_input", parsed.error.issues[0]?.message ?? "Invalid input");
    }

    const signatureFile = formData.get("signature");
    if (!(signatureFile instanceof File) || signatureFile.size === 0) {
      return ptiRefusal(400, "signature_required", "A signature is required to submit a PTI.");
    }
    if (signatureFile.type !== "image/png") {
      return ptiRefusal(400, "signature_invalid_type", "signature must be a PNG");
    }
    if (signatureFile.size > SIGNATURE_MAX_BYTES) {
      return ptiRefusal(400, "signature_too_large", "signature too large (max 2MB)");
    }

    // A previously accepted offline submission remains a success even if its
    // template was retired, its equipment assignment ended, or storage is
    // temporarily unavailable. Resolve that replay before any mutable
    // preflight or file upload; submitPti repeats the same lookup under its
    // advisory lock for concurrent first submissions.
    const replay = await withOrg(actor.orgId, (tx) =>
      findPtiReplay(actor, parsed.data.clientMutationId, tx)
    );
    if (replay.kind === "conflict") {
      return submitFailure({ ok: false, reason: "client_mutation_conflict" });
    }
    if (replay.kind === "replay") {
      return NextResponse.json({ ok: true, replayed: true, inspection: replay.inspection });
    }

    const manifest = ptiSubmitPhotosFromFormSchema.safeParse(formData.get("photos"));
    if (!manifest.success || formData.getAll("photos").length > 1) {
      return ptiRefusal(400, "invalid_photos", "The inspection photo manifest is invalid.");
    }
    const photoFiles = await readPtiSubmitPhotos(formData, manifest.data ?? []);
    if (!photoFiles.ok) return submitFailure({ ok: false, reason: "invalid_photos", issues: photoFiles.issues });
    const signatureBytes = Buffer.from(await signatureFile.arrayBuffer());
    if (formData.getAll("signature").length !== 1 || !await isDecodablePtiImage(signatureBytes, "image/png")) {
      return ptiRefusal(400, "signature_invalid_type", "signature must contain a PNG");
    }

    const now = new Date();
    // Cheap guards BEFORE paying for the R2 upload (review #328 N2): the
    // shift-day window needs no DB, and one read validates the checklist
    // against the pinned template — an invalid grid retried by a stuck phone
    // must not orphan a 2MB object per attempt. submitPti re-validates both
    // in-tx (authoritative; this is purely an upload saver).
    const preShiftDate = ptiShiftDate(
      new Date(parsed.data.completedAt),
      parsed.data.shiftDate ? new Date(`${parsed.data.shiftDate}T00:00:00.000Z`) : null
    );
    if (!isValidPtiShiftDate(preShiftDate, now, parsed.data.timeZone)) {
      return submitFailure({ ok: false, reason: "invalid_shift_date" });
    }
    const preflight = await withOrg(actor.orgId, async (tx) => {
      const template = await tx.ptiChecklistTemplate.findFirst({
        where: { id: parsed.data.templateId, orgId: actor.orgId, isActive: true },
        select: { equipmentType: true, sections: true },
      });
      const equipment = await resolveSelectedPtiEquipment(
        actor,
        {
          truckId: parsed.data.truckId,
          trailerId: parsed.data.trailerId ?? null,
          tripId: parsed.data.tripId ?? null,
        },
        tx
      );
      // The 396.13 review is checked HERE too, against the same prior report
      // submitPti will re-read in its own transaction. Same reason as the
      // item grid above: a stuck phone replaying a contradictory review must
      // not orphan a 2MB signature object per attempt (review #328 N2).
      const prior =
        parsed.data.priorReview && equipment
          ? await loadPtiPriorReviewTarget(
              actor.orgId,
              parsed.data.priorReview.inspectionId,
              equipment.truckId,
              tx
            )
          : null;
      const settings = await getPtiSettings(tx, actor.orgId);
      return { template, equipment, prior, settings };
    });
    // Routed through `submitFailure` rather than restated: the preflight and
    // the in-transaction guard must never disagree about the status, the
    // sentence or the reason for the SAME refusal.
    if (!preflight.template) {
      return submitFailure({ ok: false, reason: "template_not_found" });
    }
    if (!preflight.equipment) {
      return submitFailure({ ok: false, reason: "equipment_not_assigned" });
    }
    if (preflight.template.equipmentType !== preflight.equipment.equipmentType) {
      return submitFailure({ ok: false, reason: "template_equipment_mismatch" });
    }
    const preflightSections = preflight.template
      .sections as unknown as PtiChecklistSectionDef[];
    const preValidation = validatePtiItemsAgainstTemplate(
      preflightSections,
      parsed.data.items
    );
    if (!preValidation.ok) {
      return submitFailure({
        ok: false,
        reason: "invalid_items",
        issues: preValidation.issues,
      });
    }
    const evidence = validatePtiSubmitEvidence(preValidation.items, manifest.data ?? [], preflight.settings.requireDefectPhoto);
    if (!evidence.ok) return submitFailure(evidence);
    if (parsed.data.priorReview) {
      if (!preflight.prior) {
        return submitFailure({
          ok: false,
          reason: "invalid_prior_review",
          issues: ["The report being reviewed was not found on this truck."],
        });
      }
      const preReview = validatePtiPriorReview(
        parsed.data.priorReview,
        preflight.prior.defects,
        preValidation.items,
        ptiTemplateItemKeys(preflightSections)
      );
      if (!preReview.ok) {
        return submitFailure({
          ok: false,
          reason: "invalid_prior_review",
          issues: preReview.issues,
        });
      }
    }

    if (!isStorageConfigured()) {
      return ptiRefusal(
        503,
        "storage_unconfigured",
        "File storage isn't configured. Contact your dispatcher."
      );
    }

    // documents/pti/<orgId>/YYYY/MM/... — a new top-level namespace (distinct
    // from documents/inspections/... used by eBOL), so isOrgNamespacedKey(key,
    // orgId, "pti") holds for any future PTI-scoped serve route.
    const datePrefix = `pti/${actor.orgId}/${now.getUTCFullYear()}/${String(
      now.getUTCMonth() + 1
    ).padStart(2, "0")}`;
    // Minted BEFORE the tx (driver-docs/eBOL-sign precedent): the reverse
    // order could mint an inspection row pointing at nothing. A guard failure
    // (or a replay discovered under the transaction's advisory lock) after
    // the put no longer orphans the object — every non-success outcome below
    // is followed by a compensating delete of THIS key (D-2026-0909-14).
    const ip = clientIp(request) ?? null;
    const userAgent = request.headers.get("user-agent") ?? null;

    let result: PtiSubmitResult;
    const uploadedKeys: string[] = [];
    let submitAttempted = false;
    try {
      // Retain keys BEFORE dispatch: a remote PUT can commit then time out.
      const signatureKey = createDocumentKey({ filename: "pti-signature.png", datePrefix });
      uploadedKeys.push(signatureKey);
      await putDocument(signatureBytes, {
        key: signatureKey, filename: "pti-signature.png", contentType: "image/png", datePrefix,
      });
      const photos: PtiStoredSubmitPhoto[] = [];
      for (const photo of photoFiles.photos) {
        const fileKey = createDocumentKey({ filename: photo.filename, datePrefix });
        uploadedKeys.push(fileKey);
        await putDocument(photo.bytes, {
          key: fileKey, filename: photo.filename, contentType: photo.contentType, datePrefix,
        });
        photos.push({ sectionKey: photo.sectionKey, itemKey: photo.itemKey, clientMutationId: photo.clientMutationId, fileKey });
      }
      submitAttempted = true;
      result = await withOrg(actor.orgId, (tx) =>
        submitPti(
          actor,
          {
            clientMutationId: parsed.data.clientMutationId,
            templateId: parsed.data.templateId,
            type: parsed.data.type,
            truckId: parsed.data.truckId,
            trailerId: parsed.data.trailerId ?? null,
            tripId: parsed.data.tripId ?? null,
            odometer: parsed.data.odometer ?? null,
            startedAt: new Date(parsed.data.startedAt),
            completedAt: new Date(parsed.data.completedAt),
            shiftDateOverride: parsed.data.shiftDate
              ? new Date(`${parsed.data.shiftDate}T00:00:00.000Z`)
              : null,
            timeZone: parsed.data.timeZone,
            reportContext: parsed.data.reportContext,
            locationEvidence: parsed.data.locationEvidence,
            clientSignedAt: parsed.data.clientSignedAt ? new Date(parsed.data.clientSignedAt) : null,
            items: parsed.data.items,
            priorReview: parsed.data.priorReview ?? null,
            zoneTimings: parsed.data.zoneTimings ?? null,
            signatureKey,
            photos,
            lat: parsed.data.lat ?? null,
            lng: parsed.data.lng ?? null,
            ip,
            userAgent,
          },
          tx
        )
      );
    } catch (submitError) {
      if (!submitAttempted) {
        await Promise.all(uploadedKeys.map((key) => compensateUpload(key, "upload_threw", actor.orgId)));
        throw submitError;
      }
      try {
        // Fresh transaction: a dropped COMMIT acknowledgement may mean these
        // objects already belong to an accepted inspection. Preserve its exact
        // references; only delete this request's unreferenced uploads.
        const recovered = await withOrg(actor.orgId, (tx) => recoverPtiSubmit(actor, parsed.data.clientMutationId, tx));
        const unreferenced = uploadedKeys.filter((key) => !recovered?.referencedKeys.has(key));
        await Promise.all(unreferenced.map((key) => compensateUpload(key, "submit_threw", actor.orgId)));
        if (recovered) return NextResponse.json({ ok: true, replayed: true, inspection: recovered.inspection });
      } catch (recoveryError) {
        // Unknown ownership is not permission to delete driver evidence.
        captureError(recoveryError, {
          scope: "api.mobile.pti.POST.cleanup_deferred",
          extra: { orgId: actor.orgId, clientMutationId: parsed.data.clientMutationId, uploadedKeys },
        });
      }
      throw submitError;
    }

    if (result.ok && result.replayed) {
      // A concurrent submit of the SAME clientMutationId won the advisory
      // lock first and already has its own signature on the inspection row;
      // this request's upload is a second object nothing will ever
      // reference. Delete the NEW one, keep the original the replay resolved
      // to (submitFailure/NextResponse below still return that original).
      await Promise.all(uploadedKeys.map((key) => compensateUpload(key, "replayed_after_upload", actor.orgId)));
      return NextResponse.json(result);
    }
    if (!result.ok) {
      // Every other non-success reason (no_driver_profile,
      // client_mutation_conflict, template_not_found, equipment_not_assigned,
      // template_equipment_mismatch, invalid_shift_date, invalid_items,
      // invalid_prior_review) means submitPti wrote nothing — same rule.
      await Promise.all(uploadedKeys.map((key) => compensateUpload(key, result.reason, actor.orgId)));
      return submitFailure(result);
    }

    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof PtiMultipartError) return ptiRefusal(error.reason === "request_too_large" ? 413 : 400, error.reason, error.message);
    captureError(error, { scope: "api.mobile.pti.POST", extra: { orgId: actor.orgId } });
    return ptiRefusal(500, "submit_failed", "Failed to submit PTI");
  }
}

export async function GET(request: NextRequest) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  if (!mobileCapabilitiesForRole(actor.role).includes("pti.submit")) {
    return NextResponse.json({ error: "You do not have access to PTI history." }, { status: 403 });
  }

  const daysRaw = new URL(request.url).searchParams.get("days");
  const parsedDays = Number.parseInt(daysRaw ?? "", 10);
  const days = Math.min(
    Math.max(Number.isFinite(parsedDays) && parsedDays > 0 ? parsedDays : DEFAULT_HISTORY_DAYS, 1),
    MAX_HISTORY_DAYS
  );

  try {
    const includeArchived = new URL(request.url).searchParams.get("includeArchived") === "true";
    const result = await withOrg(actor.orgId, (tx) => listPtiForDriver(actor, { days, includeArchived }, tx));
    if (!result.ok) {
      return NextResponse.json(
        { error: "Your driver profile is not linked to this account." },
        { status: 403 }
      );
    }
    return NextResponse.json(result);
  } catch (error) {
    captureError(error, { scope: "api.mobile.pti.GET", extra: { orgId: actor.orgId } });
    return NextResponse.json({ error: "Failed to load PTI history" }, { status: 500 });
  }
}
