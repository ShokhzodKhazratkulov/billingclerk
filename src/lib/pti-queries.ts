import { getPtiSettings } from "./pti-settings";
import { readPtiOccurrence } from "./pti-policy";
import { ptiPolicyPeriod, type PtiPolicy } from "./pti-policy-contract";
import { getPtiOperationTasks, type PtiOperationTask } from "./pti-operation-tasks";
/**
 * PTI read projections — today status (+ streak + active template) and the
 * driver's own submission history. UTC day-scoping throughout (date-utils.ts,
 * the app's one day authority); streak is the pure Set-of-days function in
 * pti-day.ts.
 */
import "server-only";
import { addDaysUTC, startOfDayUTC, toDayStringUTC } from "@/lib/date-utils";
import type { MobileContext } from "@/lib/mobile/context";
import type {
  MobilePtiEquipmentOption,
  MobilePtiHistoryEntry,
  MobilePtiTemplate,
  PtiEquipmentEmptyReason,
  PtiEquipmentType,
} from "@/lib/mobile/pti-contract";
import { computePtiStreak, isPtiFlaggedQuick } from "@/lib/pti-day";
import type { Db } from "@/lib/pti-db";
import {
  assignedPtiEquipment,
  ptiEquipmentEmptyReason,
  ptiEquipmentOptions,
} from "@/lib/pti-equipment";
import {
  ptiLastInspectionsForOptions,
  ptiPriorGroundsRig,
  ptiReviewRequired,
  ptiTemplateItemKeys,
} from "@/lib/pti-prior-review";
import { PTI_TEMPLATE_SELECT, projectPtiTemplate } from "@/lib/pti-projection";
import { ensureActivePtiTemplate } from "@/lib/pti-seed";
import {
  PTI_TEMPLATE_CONTENT_VERSION,
  inferPtiEquipmentType,
} from "@/lib/pti-templates";

/** How far back the streak read looks for distinct shift days. A driver with
 *  a longer unbroken streak than this is a real (delightful) edge case that
 *  simply truncates — not a correctness concern for the read. */
const STREAK_LOOKBACK_ROWS = 400;

export const MOBILE_PTI_HISTORY_LIMIT = 200;

export type PtiTodayResult =
  | {
      ok: true;
      today: {
        preTrip: { completed: boolean; inspectionId: string | null };
        postTrip: { completed: boolean; inspectionId: string | null };
      };
      streak: number;
      shiftDate: string;
      requireDefectPhoto: boolean;
      policy: PtiPolicy;
      operationTasks: PtiOperationTask[];
      equipmentOptions: MobilePtiEquipmentOption[];
      equipmentEmptyReason?: PtiEquipmentEmptyReason;
      templates: MobilePtiTemplate[];
      template: MobilePtiTemplate;
    }
  | { ok: false; reason: "no_driver_profile" };

/**
 * Today's PreTrip/PostTrip completion state, the driver's streak, and the
 * active template for their equipment type (default CarHaulTruck — see
 * inferPtiEquipmentType). May insert a PtiChecklistTemplate row on first use
 * for this org+equipmentType (ensureActivePtiTemplate); a lost first-use race
 * PROPAGATES a unique-violation out of this tx — the caller (GET
 * /pti/today) retries the whole withOrg operation once.
 */
export async function getPtiToday(
  actor: MobileContext,
  options: { timeZone: string },
  tx: Db
): Promise<PtiTodayResult> {
  if (!actor.driverId) return { ok: false, reason: "no_driver_profile" };
  const settings = await getPtiSettings(tx, actor.orgId);

  const driver = await tx.driver.findFirst({
    where: { id: actor.driverId, orgId: actor.orgId },
    select: { trailerType: true },
  });
  const fallbackType: PtiEquipmentType = inferPtiEquipmentType(driver?.trailerType ?? null);
  const assigned = await assignedPtiEquipment(actor, tx);
  const equipmentTypes = new Set<PtiEquipmentType>([
    fallbackType,
    ...assigned.map((option) => option.equipmentType),
  ]);
  const templateRows = await Promise.all(
    [...equipmentTypes].map((equipmentType) =>
      ensureActivePtiTemplate(actor.orgId, equipmentType, tx)
    )
  );
  const templateIds = new Map<PtiEquipmentType, string>();
  for (const row of templateRows) {
    const equipmentType = row.equipmentType as PtiEquipmentType;
    templateIds.set(equipmentType, row.id);
  }

  // EVERY active template, not just the newest (F1, review of wave 3).
  //
  // The C-65 rollout window leaves v1 ACTIVE alongside v2 for one release
  // precisely so a phone that went offline holding a v1 draft can still
  // submit it. But the client resolves a queued draft's `templateId` against
  // THIS array — so returning only the newest row stranded exactly the
  // drafts the window exists to protect: the queued submission could never
  // find its template, sat in PendingLocalState forever, and a signed
  // inspection never reached the server. Newest FIRST per equipment type, so
  // "the first one" is still the right default for a NEW draft, and
  // `equipmentOptions[].templateId` keeps pointing at the newest.
  //
  // BOUNDED to the current and the PREVIOUS generation. The window is one
  // release by design, but if retiring v1 ever slips, an unbounded read would
  // grow `today.templates` — and with it every driver's home-screen payload —
  // one whole checklist per generation, forever. Two generations is exactly
  // what the window needs: a queued draft can only name the content that was
  // active when it was created.
  const activeRows = await tx.ptiChecklistTemplate.findMany({
    where: {
      orgId: actor.orgId,
      equipmentType: { in: [...equipmentTypes] },
      isActive: true,
      contentVersion: { gte: PTI_TEMPLATE_CONTENT_VERSION - 1 },
    },
    select: PTI_TEMPLATE_SELECT,
    orderBy: { version: "desc" },
  });
  const seenTemplateIds = new Set<string>();
  const orderedRows: typeof templateRows = [];
  for (const row of templateRows) {
    // The just-ensured newest row leads its equipment type. It is already in
    // activeRows (same tx sees its own insert); this only fixes the order.
    if (seenTemplateIds.has(row.id)) continue;
    seenTemplateIds.add(row.id);
    orderedRows.push(row);
  }
  for (const row of activeRows) {
    if (seenTemplateIds.has(row.id)) continue;
    seenTemplateIds.add(row.id);
    orderedRows.push(row as unknown as (typeof templateRows)[number]);
  }
  const templates = orderedRows.map(projectPtiTemplate);

  // The key vocabulary of the template TODAY's inspection will use, per
  // equipment type — what decides whether a prior defect can be carried
  // forward into today's walk at all (F2).
  const todayKeysByType = new Map<PtiEquipmentType, ReadonlySet<string>>();
  for (const row of templateRows) {
    todayKeysByType.set(
      row.equipmentType as PtiEquipmentType,
      ptiTemplateItemKeys(
        (row.sections ?? []) as unknown as MobilePtiTemplate["sections"]
      )
    );
  }
  const resolvedOptions = await ptiEquipmentOptions(assigned, templateIds);

  // 49 CFR 396.13(b): the driver must review the LAST report on this rig
  // before driving it, and only when that report listed defects. Both facts
  // are SERVER-DERIVED here (C-2) and ride on `today`, so the client needs no
  // extra query key to see a new report (C-4).
  const lastInspections = await ptiLastInspectionsForOptions(
    actor.orgId,
    resolvedOptions.map((option) => ({
      truckId: option.truckId,
      trailerId: option.trailerId,
      todayItemKeys: todayKeysByType.get(option.equipmentType) ?? new Set<string>(),
    })),
    tx
  );
  const equipmentOptions: MobilePtiEquipmentOption[] = [];
  let groundedUnit = false;
  for (const option of resolvedOptions) {
    const lastInspection = lastInspections.get(option.truckId) ?? null;
    // DEAD-END GUARD (C-26). submitPti already flips Truck.status to
    // OutOfService, which drops the rig upstream in assignedPtiEquipment —
    // but an admin can flip the truck back to Active without the shop ever
    // certifying the defect, and then the ONLY thing still holding the line
    // is this check. A rig the carrier has not certified is not inspectable.
    if (ptiPriorGroundsRig(lastInspection)) {
      groundedUnit = true;
      continue;
    }
    equipmentOptions.push({
      ...option,
      routine: await readPtiOccurrence(actor, option, settings.policy, new Date(), { purpose: "routine" }, tx),
      lastInspection,
      reviewRequired: ptiReviewRequired(lastInspection),
    });
  }

  // Only named when the happy path already came back empty. A rig excluded
  // just above names ITS cause without a query; otherwise ask the driver's
  // profile whether a linked unit is grounded.
  const equipmentEmptyReason =
    equipmentOptions.length === 0
      ? groundedUnit
        ? ("unit_out_of_service" as const)
        : await ptiEquipmentEmptyReason(actor, tx)
      : undefined;
  const template =
    templates.find((candidate) => candidate.equipmentType === fallbackType) ?? templates[0];
  if (!template) {
    throw new Error("PTI template provisioning returned no active template");
  }

  const shiftDate = ptiPolicyPeriod(settings.policy, new Date()).day;
  const todayStart = new Date(`${shiftDate}T00:00:00.000Z`);
  const [preTrip, postTrip, recent] = await Promise.all([
    tx.ptiInspection.findFirst({
      where: {
        orgId: actor.orgId,
        driverId: actor.driverId,
        shiftDate: todayStart,
        type: "PreTrip",
        // prisma-not-ok: status is NOT NULL (default "Completed") — no NULL rows dropped (C-1).
        status: { not: "Voided" },
      },
      select: { id: true },
      orderBy: { createdAt: "desc" },
    }),
    tx.ptiInspection.findFirst({
      where: {
        orgId: actor.orgId,
        driverId: actor.driverId,
        shiftDate: todayStart,
        type: "PostTrip",
        // prisma-not-ok: status is NOT NULL (default "Completed") — no NULL rows dropped (C-1).
        status: { not: "Voided" },
      },
      select: { id: true },
      orderBy: { createdAt: "desc" },
    }),
    tx.ptiInspection.findMany({
      where: { orgId: actor.orgId, driverId: actor.driverId, status: "Completed" },
      select: { shiftDate: true },
      orderBy: { shiftDate: "desc" },
      take: STREAK_LOOKBACK_ROWS,
    }),
  ]);

  // Set-of-days (not a positional walk): a PreTrip + PostTrip on the same
  // shift day must collapse to ONE day for the streak, never break it.
  const days = new Set(recent.map((row) => toDayStringUTC(row.shiftDate)));

  return {
    ok: true,
    today: {
      preTrip: { completed: Boolean(preTrip), inspectionId: preTrip?.id ?? null },
      postTrip: { completed: Boolean(postTrip), inspectionId: postTrip?.id ?? null },
    },
    requireDefectPhoto: settings.requireDefectPhoto,
    policy: settings.policy,
    operationTasks: await getPtiOperationTasks(actor, equipmentOptions, settings.policy, tx),
    streak: computePtiStreak(days, todayStart),
    shiftDate,
    equipmentOptions,
    ...(equipmentEmptyReason ? { equipmentEmptyReason } : {}),
    templates,
    template,
  };
}

export type PtiHistoryResult =
  | { ok: true; inspections: MobilePtiHistoryEntry[]; truncated: boolean }
  | { ok: false; reason: "no_driver_profile" };

/** The driver's own submission history over the last `days` days (summary
 *  rows — no item grid, to keep a multi-week list light). Row-scoped to the
 *  authenticated driver; never another driver's PTIs even for an office
 *  role (this slice ships driver-only mobile routes — no admin fan-out). */
export async function listPtiForDriver(
  actor: MobileContext,
  options: { days: number; includeArchived?: boolean },
  tx: Db
): Promise<PtiHistoryResult> {
  if (!actor.driverId) return { ok: false, reason: "no_driver_profile" };

  const since = startOfDayUTC(addDaysUTC(new Date(), -options.days));
  const rows = await tx.ptiInspection.findMany({
    where: { orgId: actor.orgId, driverId: actor.driverId, shiftDate: { gte: since }, ...(options.includeArchived ? {} : { archivedAt: null }) },
    select: {
      id: true,
      type: true,
      truckId: true,
      trailerId: true,
      tripId: true,
      truckLabelSnapshot: true,
      trailerLabelSnapshot: true,
      equipmentLabel: true,
      shiftDate: true,
      odometer: true,
      startedAt: true,
      completedAt: true,
      durationSec: true,
      hasDefects: true,
      safeToOperate: true,
      status: true,
      archivedAt: true,
      locationStatus: true,
      policyTimeZone: true,
      receivedAt: true,
      _count: { select: { defects: true } },
    },
    orderBy: [{ shiftDate: "desc" }, { createdAt: "desc" }],
    take: MOBILE_PTI_HISTORY_LIMIT + 1,
  });

  const truncated = rows.length > MOBILE_PTI_HISTORY_LIMIT;
  const window = truncated ? rows.slice(0, MOBILE_PTI_HISTORY_LIMIT) : rows;

  return {
    ok: true,
    truncated,
    inspections: window.map((row) => ({
      id: row.id,
      type: row.type === "PostTrip" ? "PostTrip" : "PreTrip",
      truckId: row.truckId,
      trailerId: row.trailerId,
      tripId: row.tripId,
      truckLabelSnapshot: row.truckLabelSnapshot,
      trailerLabelSnapshot: row.trailerLabelSnapshot,
      equipmentLabel: row.equipmentLabel,
      shiftDate: toDayStringUTC(row.shiftDate),
      odometer: row.odometer,
      startedAt: row.startedAt.toISOString(),
      completedAt: row.completedAt.toISOString(),
      durationSec: row.durationSec,
      flaggedQuick: isPtiFlaggedQuick(row.durationSec),
      hasDefects: row.hasDefects,
      safeToOperate: row.safeToOperate,
      defectCount: row._count.defects,
      status: row.status === "Voided" ? "Voided" : "Completed",
      archivedAt: row.archivedAt?.toISOString() ?? null,
      locationStatus: row.locationStatus,
      timeZone: row.policyTimeZone,
      receivedAt: row.receivedAt.toISOString(),
    })),
  };
}
