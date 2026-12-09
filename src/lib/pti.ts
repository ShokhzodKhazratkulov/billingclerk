/**
 * PTI / DVIR submission core. One-shot, like the owner's CoDriver product:
 * the native app captures the whole checklist + signature offline and posts
 * it once — there is no Draft PtiInspection row (contrast LoadInspection's
 * Draft→PickupSigned→Completed machine, which models a two-party BOL
 * hand-off; a PTI is one driver's solo attestation).
 *
 * Defect-class guards baked in:
 *  - C-2: hasDefects/safeToOperate are SERVER-DERIVED from the item/defect
 *    rows this function itself creates — nothing the client sends for those
 *    two fields is ever read.
 *  - C-5: durationSec is SERVER-CLAMPED (clampPtiDurationSec) from the
 *    client's own start/complete timestamps, never trusted as-is.
 *  - C-7: idempotent on clientMutationId — an advisory lock serializes
 *    concurrent replays, and a matching row short-circuits to the SAME
 *    result rather than double-booking a submission.
 *  - IDOR: signatureKey is minted by the ROUTE (putDocument) before this is
 *    called — never a client-supplied storage pointer (audit #1 precedent).
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { logAction } from "@/lib/audit";
import type { MobileContext } from "@/lib/mobile/context";
import type {
  MobilePtiInspection,
  MobilePtiZoneTiming,
  PtiChecklistSectionDef,
  PtiType,
} from "@/lib/mobile/pti-contract";
import {
  loadPtiPriorReviewTarget,
  ptiTemplateItemKeys,
  validatePtiPriorReview,
  type PtiPriorReviewInput,
} from "@/lib/pti-prior-review";
import {
  clampPtiDurationSec,
  isPtiFlaggedQuick,
  isValidPtiShiftDate,
  ptiShiftDate,
} from "@/lib/pti-day";
import type { Db } from "@/lib/pti-db";
import { resolveSelectedPtiEquipment } from "@/lib/pti-equipment";
import {
  PTI_INSPECTION_DETAIL_SELECT,
  projectPtiInspectionDetail,
  type PtiInspectionDetailRow,
} from "@/lib/pti-projection";
import { validatePtiItemsAgainstTemplate, type PtiItemInput } from "@/lib/pti-validation";
import { getPtiSettings, takePtiSettingsLock } from "@/lib/pti-settings";
import { validatePtiSubmitEvidence, type PtiEvidenceCheck, type PtiStoredSubmitPhoto } from "@/lib/pti-submit-evidence";
import { findPtiSubmissionFence } from "@/lib/pti-submission-fence";
import { lockPtiRig, readPtiOccurrence, validPtiOperation } from "./pti-policy";
import { ptiLocationQualifies, ptiPolicyPeriod, type PtiLocationEvidence, type PtiReportContext } from "./pti-policy-contract";
import { lockLoadDriverRowsTx } from "./p6/load-update-guard";
import { validPtiClock } from "./pti-clock";
import { bindPtiBeforeLoadingRig } from "./pti-operation-context";

/** Zones cleared in under 8 s. The spec's pencil-whip signal — a NUMBER in
 *  the audit payload, never a gate (Motive ships no minimum-duration setting;
 *  feedback, not friction, is what moved checklist accuracy). */
export const PTI_ZONE_QUICK_THRESHOLD_SEC = 8;

export function countPtiQuickZones(
  timings: readonly MobilePtiZoneTiming[] | null | undefined
): number {
  if (!timings) return 0;
  return timings.filter((zone) => {
    // A zone that was entered and NEVER cleared has no dwell time at all —
    // it is not a fast zone, it is an unfinished one, and counting it as
    // "under 8 s" would invent a pencil-whip signal out of an abandoned walk.
    if (zone.clearedAt === null) return false;
    const entered = Date.parse(zone.enteredAt);
    const cleared = Date.parse(zone.clearedAt);
    if (Number.isNaN(entered) || Number.isNaN(cleared)) return false;
    return (cleared - entered) / 1000 < PTI_ZONE_QUICK_THRESHOLD_SEC;
  }).length;
}

export interface PtiSubmitInput {
  clientMutationId: string;
  templateId: string;
  type: PtiType;
  truckId: string;
  trailerId: string | null;
  tripId: string | null;
  odometer: number | null;
  startedAt: Date;
  completedAt: Date;
  shiftDateOverride: Date | null;
  timeZone: string;
  items: PtiItemInput[];
  /** 49 CFR 396.13 review of the previous report on this rig — optional; an
   *  older client (or a clean prior report) sends none. */
  priorReview: PtiPriorReviewInput | null;
  /** Per-zone dwell telemetry — NEVER a gate. */
  zoneTimings: MobilePtiZoneTiming[] | null;
  /** Server-minted storage key — the ROUTE uploads the signature PNG and
   *  hands the key here (never a client-supplied pointer). */
  signatureKey: string;
  /** Actual uploaded files; keys are minted by the route, never accepted from JSON. */
  photos?: PtiStoredSubmitPhoto[];
  lat: number | null;
  lng: number | null;
  ip: string | null;
  userAgent: string | null;
  reportContext?: PtiReportContext | null;
  locationEvidence?: PtiLocationEvidence | null;
  clientSignedAt?: Date | null;
}

export type PtiSubmitResult =
  | { ok: true; replayed: boolean; inspection: MobilePtiInspection }
  | { ok: false; reason: "no_driver_profile" }
  | { ok: false; reason: "client_mutation_conflict" }
  | { ok: false; reason: "submission_superseded" }
  | { ok: false; reason: "template_not_found" }
  | { ok: false; reason: "equipment_not_assigned" }
  | { ok: false; reason: "template_equipment_mismatch" }
  | { ok: false; reason: "invalid_shift_date" }
  | { ok: false; reason: "occurrence_completed"; inspectionId: string }
  | { ok: false; reason: "invalid_report_context" }
  | { ok: false; reason: "invalid_items"; issues: string[] }
  | Exclude<PtiEvidenceCheck, { ok: true }>
  | { ok: false; reason: "invalid_prior_review"; issues: string[] };

export type PtiReplayLookup =
  | { kind: "none" }
  | { kind: "conflict" }
  | { kind: "replay"; inspection: MobilePtiInspection };

/**
 * Resolve an offline replay without exposing another driver's inspection.
 * clientMutationId is unique per organization, so a collision owned by a
 * different driver must fail closed instead of returning that driver's row.
 */
export async function findPtiReplay(
  actor: MobileContext,
  clientMutationId: string,
  tx: Db
): Promise<PtiReplayLookup> {
  if (!actor.driverId) return { kind: "none" };
  const replay = await tx.ptiInspection.findFirst({
    where: { orgId: actor.orgId, clientMutationId },
    select: { ...PTI_INSPECTION_DETAIL_SELECT, driverId: true },
  });
  if (!replay) return { kind: "none" };
  if (replay.driverId !== actor.driverId) return { kind: "conflict" };
  return {
    kind: "replay",
    inspection: projectPtiInspectionDetail(replay as PtiInspectionDetailRow),
  };
}

/**
 * Submit one PTI. Idempotent on clientMutationId — an offline phone retrying
 * a submit (or an app-restart resend of an already-accepted queue item) must
 * not create a second inspection for the same shift.
 */
export async function submitPti(
  actor: MobileContext,
  input: PtiSubmitInput,
  tx: Db
): Promise<PtiSubmitResult> {
  if (!actor.driverId) return { ok: false, reason: "no_driver_profile" };

  await takeAdvisoryXactLock(tx, `${actor.orgId}:pti:${input.clientMutationId}`);

  const replay = await findPtiReplay(actor, input.clientMutationId, tx);
  if (replay.kind === "conflict") {
    return { ok: false, reason: "client_mutation_conflict" };
  }
  if (replay.kind === "replay") {
    return {
      ok: true,
      replayed: true,
      inspection: replay.inspection,
    };
  }
  if (await findPtiSubmissionFence(actor.orgId, actor.driverId, input.clientMutationId, tx)) {
    return { ok: false, reason: "submission_superseded" };
  }
  // Driver FK/key-share writes must follow the same Driver -> settings ->
  // fleet -> occurrence order as Trip and Direct work transitions.
  await lockLoadDriverRowsTx(tx, actor.orgId, [actor.driverId]);
  await takePtiSettingsLock(tx, actor.orgId);

  // isActive: a retired template (an org pulled a deficient checklist) must
  // not stay submittable forever; the client-sent id still PINS the version
  // it fetched (right for the fetch→submit race), it just can't resurrect a
  // retired one (review #328 F4).
  const template = await tx.ptiChecklistTemplate.findFirst({
    where: { id: input.templateId, orgId: actor.orgId, isActive: true },
    select: { id: true, equipmentType: true, sections: true },
  });
  if (!template) return { ok: false, reason: "template_not_found" };

  const equipment = await resolveSelectedPtiEquipment(
    actor,
    {
      truckId: input.truckId,
      trailerId: input.trailerId,
      tripId: input.tripId,
    },
    tx
  );
  if (!equipment) return { ok: false, reason: "equipment_not_assigned" };
  if (template.equipmentType !== equipment.equipmentType) {
    return { ok: false, reason: "template_equipment_mismatch" };
  }

  const sections = template.sections as unknown as PtiChecklistSectionDef[];
  const validation = validatePtiItemsAgainstTemplate(sections, input.items);
  if (!validation.ok) return { ok: false, reason: "invalid_items", issues: validation.issues };

  // Authoritative policy is read inside the write transaction, after replay.
  // A cached client setting or metadata-only photo cannot satisfy this guard.
  const settings = await getPtiSettings(tx, actor.orgId);
  const receivedAt = new Date();
  if (!validPtiClock(input, receivedAt, settings.policy.timeZone)) return { ok: false, reason: "invalid_shift_date" };
  const context = input.reportContext ?? { purpose: "routine" as const };
  if (context.purpose === "beforeLoading" && context.operation) await bindPtiBeforeLoadingRig(actor, context.operation, tx);
  const rig = { truckId: equipment.truckId, trailerId: equipment.trailerId };
  await lockPtiRig(actor.orgId, actor.driverId, rig, tx);
  if (!(await validPtiOperation(actor, rig, context, tx, input.completedAt)) ||
      (context.purpose === "newDefect" && !validation.items.some((item) => item.result === "Fail"))) {
    return { ok: false, reason: "invalid_report_context" };
  }
  const hasOccurrence = ["routine", "beforeLoading", "afterUnloading"].includes(context.purpose);
  const occurrence = hasOccurrence ? await readPtiOccurrence(actor, rig, settings.policy, input.completedAt, context, tx) : null;
  if (occurrence?.inspectionId) return { ok: false, reason: "occurrence_completed", inspectionId: occurrence.inspectionId };
  const evidence = validatePtiSubmitEvidence(validation.items, input.photos ?? [], settings.requireDefectPhoto);
  if (!evidence.ok) return evidence;

  // The 396.13 review is validated against the REAL prior report — its own
  // defect rows, scoped to this org and to the same truck — and against
  // today's answers, BEFORE anything is written. A StillPresent disposition
  // whose item is not Fail today would make the record contradict itself.
  let priorReview: {
    priorInspectionId: string;
    dispositions: { defectId: string; disposition: string }[];
  } | null = null;
  if (input.priorReview) {
    const prior = await loadPtiPriorReviewTarget(
      actor.orgId,
      input.priorReview.inspectionId,
      equipment.truckId,
      tx
    );
    if (!prior) {
      return {
        ok: false,
        reason: "invalid_prior_review",
        issues: ["The report being reviewed was not found on this truck."],
      };
    }
    const reviewCheck = validatePtiPriorReview(
      input.priorReview,
      prior.defects,
      validation.items,
      // TODAY's template — the one the driver was actually handed. A prior
      // defect whose item is not in it cannot be marked Fail today, so the
      // StillPresent rule does not demand one (F2).
      ptiTemplateItemKeys(sections)
    );
    if (!reviewCheck.ok) {
      return { ok: false, reason: "invalid_prior_review", issues: reviewCheck.issues };
    }
    priorReview = {
      priorInspectionId: prior.id,
      dispositions: reviewCheck.dispositions,
    };
  }

  const durationSec = clampPtiDurationSec(input.startedAt, input.completedAt);
  const submittedShiftDate = ptiShiftDate(input.completedAt, input.shiftDateOverride);
  const shiftDate = new Date(`${ptiPolicyPeriod(settings.policy, input.completedAt).day}T00:00:00.000Z`);
  // Applies to the DERIVED path too, so a bogus completedAt can't route
  // around the override check (review #328 F1).
  if (!isValidPtiShiftDate(submittedShiftDate, receivedAt, input.timeZone)) {
    return { ok: false, reason: "invalid_shift_date" };
  }
  const hasDefects = validation.items.some((item) => item.result === "Fail");
  const defectInputs = validation.items
    .filter((item) => item.result === "Fail")
    .map((item) => ({
      sectionKey: item.sectionKey,
      itemKey: item.itemKey,
      severity: item.severity ?? "NeedsRepair",
      note: item.note,
    }));
  // safeToOperate is FALSE only when a Fail carries OutOfService severity —
  // Minor/NeedsRepair defects don't ground the vehicle. Server-derived,
  // ignoring anything the client sends for this field (C-2).
  const safeToOperate = !defectInputs.some((defect) => defect.severity === "OutOfService");

  const created = await tx.ptiInspection.create({
    data: {
      orgId: actor.orgId,
      driverId: actor.driverId,
      templateId: template.id,
      truckId: equipment.truckId,
      trailerId: equipment.trailerId,
      tripId: equipment.tripId,
      truckLabelSnapshot: equipment.truckLabelSnapshot,
      trailerLabelSnapshot: equipment.trailerLabelSnapshot,
      equipmentLabel: equipment.trailerLabelSnapshot
        ? `${equipment.truckLabelSnapshot} + ${equipment.trailerLabelSnapshot}`
        : equipment.truckLabelSnapshot,
      type: input.type,
      shiftDate,
      odometer: input.odometer,
      startedAt: input.startedAt,
      completedAt: input.completedAt,
      durationSec,
      hasDefects,
      safeToOperate,
      status: "Completed",
      signatureKey: input.signatureKey,
      signedAt: new Date(),
      clientSignedAt: input.clientSignedAt ?? null,
      occurrenceKey: occurrence?.occurrenceKey ?? null,
      reportPurpose: context.purpose,
      policyTimeZone: settings.policy.timeZone,
      policySnapshot: { ...settings.policy, context, submittedTimeZone: input.timeZone, submittedShiftDate: submittedShiftDate.toISOString() },
      locationCapturedAt: input.locationEvidence?.capturedAt ? new Date(input.locationEvidence.capturedAt) : null,
      locationAccuracy: input.locationEvidence?.accuracy ?? null,
      locationStatus: ptiLocationQualifies({ lat: input.lat, lng: input.lng, signedAt: input.clientSignedAt ?? input.completedAt, receivedAt, evidence: input.locationEvidence ?? null })
        ? "captured" : input.locationEvidence?.status === "captured" ? "inaccurate" : input.locationEvidence?.status ?? "unavailable",
      signedLat: input.lat,
      signedLng: input.lng,
      signedIp: input.ip,
      signedUserAgent: input.userAgent,
      // Telemetry, stored verbatim after shape validation. Prisma's Json
      // input needs a plain-object-shaped value; the array is nominally typed
      // (MobilePtiZoneTiming[]), so this is a structural cast, not a
      // validation bypass — pti-seed.ts casts its sections for the same reason.
      ...(input.zoneTimings
        ? { zoneTimings: input.zoneTimings as unknown as Prisma.InputJsonValue }
        : {}),
      clientMutationId: input.clientMutationId,
      // NO orgId in either nested create: PtiItemResult and PtiDefect reach
      // this row through the COMPOSITE relation [orgId, inspectionId], so
      // Prisma derives it from the parent and passing it 500'd every submit
      // (D-2026-0909-4, C-78). Guarded by pti-submit.db.test.ts (real client)
      // and by pti-fake-tx.fixture.ts's assertNoNestedOrgId (unit suite).
      items: {
        create: validation.items.map((item) => ({
          sectionKey: item.sectionKey,
          itemKey: item.itemKey,
          result: item.result,
          note: item.note,
        })),
      },
      defects: {
        create: defectInputs.map((defect) => ({
          sectionKey: defect.sectionKey,
          itemKey: defect.itemKey,
          severity: defect.severity,
          note: defect.note,
        })),
      },
      // Composite [orgId, inspectionId] relation: Prisma inherits orgId (C-78).
      photos: {
        create: (input.photos ?? []).map((photo) => ({
          sectionKey: photo.sectionKey,
          itemKey: photo.itemKey,
          clientMutationId: photo.clientMutationId,
          fileKey: photo.fileKey,
        })),
      },
    },
    select: PTI_INSPECTION_DETAIL_SELECT,
  });

  // SAME TRANSACTION as the inspection it belongs to: a certification that
  // survived without its report — or a report without the certification the
  // driver signed — would be a DOT record that lies. Written as its own
  // statement rather than a nested create because the relation is composite
  // ([orgId, inspectionId]) and Prisma's nested create cannot carry orgId.
  // @@unique([orgId, inspectionId]) makes a replayed submit unable to append
  // a second review.
  if (priorReview) {
    await tx.ptiPriorReview.create({
      data: {
        orgId: actor.orgId,
        inspectionId: created.id,
        priorInspectionId: priorReview.priorInspectionId,
        driverId: actor.driverId,
        dispositions: priorReview.dispositions as unknown as Prisma.InputJsonValue,
        // COPIED, not referenced: a later re-sign of the inspection must not
        // silently restate what this certification was signed with.
        signatureKey: input.signatureKey,
      },
    });
  }

  if (!safeToOperate) {
    const groundedTruck = await tx.truck.updateMany({
      where: { id: equipment.truckId, orgId: actor.orgId, status: "Active" },
      data: { status: "OutOfService" },
    });
    if (groundedTruck.count !== 1) {
      throw new Error("PTI grounding invariant lost: selected truck was not Active");
    }
    if (equipment.trailerId) {
      const groundedTrailer = await tx.trailer.updateMany({
        where: { id: equipment.trailerId, orgId: actor.orgId, status: "Active" },
        data: { status: "OutOfService" },
      });
      if (groundedTrailer.count !== 1) {
        throw new Error("PTI grounding invariant lost: selected trailer was not Active");
      }
    }
  }

  await logAction(
    actor,
    {
      action: "pti.submit",
      entityType: "PtiInspection",
      entityId: created.id,
      changes: {
        after: {
          type: created.type,
          hasDefects,
          safeToOperate,
          truckId: equipment.truckId,
          trailerId: equipment.trailerId,
          tripId: equipment.tripId,
          durationSec,
          flaggedQuick: isPtiFlaggedQuick(durationSec),
          // Pencil-whip telemetry for the owner's weekly review (Ludwig: a
          // near-zero defect rate across weeks is the tell). Recorded, never
          // enforced — no submission is ever blocked on these.
          zoneCount: sections.length,
          zoneTimingCount: input.zoneTimings?.length ?? 0,
          zonesUnderEightSeconds: countPtiQuickZones(input.zoneTimings),
          priorReviewed: priorReview !== null,
          priorReviewStillPresent:
            priorReview?.dispositions.filter((d) => d.disposition === "StillPresent")
              .length ?? 0,
        },
      },
      route: "POST /api/mobile/v1/pti",
      ip: input.ip ?? undefined,
      userAgent: input.userAgent ?? undefined,
    },
    tx
  );

  return {
    ok: true,
    replayed: false,
    inspection: projectPtiInspectionDetail(created as unknown as PtiInspectionDetailRow),
  };
}

/** Void (future admin route — not wired to an API endpoint in this slice):
 *  Completed → Voided, terminal, single-use updateMany (C-7 — count 0 →
 *  caller's 409). voidReason is required, mirroring the settlement/eBOL
 *  void norm (a terminal audit event, not a soft toggle).
 *
 *  DEFECT LIFECYCLE CONTRACT (review #328 N1): the inspection's PtiDefect
 *  rows keep their own status untouched — a void does not rewrite defect
 *  history. Any fleet defect queue built on @@index([orgId, status]) MUST
 *  join through the inspection and filter `inspection.status != "Voided"`,
 *  or it will surface defects whose parent record was retracted. */
export type PtiVoidResult = { ok: true } | { ok: false; reason: "conflict" };

export async function voidPti(
  orgId: string,
  inspectionId: string,
  voidReason: string,
  tx: Db
): Promise<PtiVoidResult> {
  const res = await tx.ptiInspection.updateMany({
    where: { id: inspectionId, orgId, status: "Completed" },
    data: { status: "Voided", voidedAt: new Date(), voidReason },
  });
  return res.count === 1 ? { ok: true } : { ok: false, reason: "conflict" };
}
