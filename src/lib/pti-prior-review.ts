/**
 * 49 CFR 396.13 — the driver's review of the PREVIOUS inspection report.
 *
 * Two halves, both here because they share one vocabulary (which prior
 * defects apply to today's rig):
 *
 *  READ  — `ptiLastInspectionsForOptions` finds the last completed report per
 *          rig for GET /pti/today, filters its defects per 396.13(c), and
 *          derives `reviewRequired`.
 *  WRITE — `validatePtiPriorReview` is a PURE, zero-import business validator
 *          run inside submitPti's transaction: a `StillPresent` disposition
 *          whose item is not Fail in today's grid is REFUSED, so the record
 *          can never contradict itself.
 *
 * Defect-class guards:
 *  - C-2: `reviewRequired` is SERVER-DERIVED from the prior report's defect
 *    rows. Nothing the client claims about having reviewed anything is read.
 *  - C-1: every query is org-scoped and matches `status: "Completed"`
 *    POSITIVELY on a NOT NULL column, rather than `{ not: "Voided" }` — a
 *    retracted report is not a report, and a positive match can never drop a
 *    row to NULL semantics.
 *  - C-18: the deciding fact — the driver's note AND the carrier's
 *    certification — is projected onto the wire, never withheld.
 */
import "server-only";
import { toDayStringUTC } from "@/lib/date-utils";
import {
  isPtiDefectSeverity,
  isPtiTrailerScopedItem,
  PTI_PRIOR_REVIEW_DISPOSITIONS,
  type MobilePtiLastInspection,
  type MobilePtiPriorDefect,
  type PtiChecklistSectionDef,
  type PtiDefectStatus,
  type PtiPriorReviewDisposition,
  type PtiType,
} from "@/lib/mobile/pti-contract";
import type { Db } from "@/lib/pti-db";

/** One rig to look a prior report up for. `todayItemKeys` is the
 *  "section:item" key set of the template TODAY's inspection will use — it is
 *  what decides whether a prior defect can be carried forward into today's
 *  walk at all (see MobilePtiPriorDefect.onTodaysChecklist). */
export interface PtiPriorLookupTarget {
  truckId: string;
  trailerId: string | null;
  todayItemKeys: ReadonlySet<string>;
}

/** "section:item" keys of a template — the one vocabulary both the carry-
 *  forward projection and the StillPresent rule are written against. */
export function ptiTemplateItemKeys(
  sections: PtiChecklistSectionDef[]
): Set<string> {
  const keys = new Set<string>();
  for (const section of sections) {
    for (const item of section.items) keys.add(`${section.key}:${item.key}`);
  }
  return keys;
}

/** What the client posts as the `priorReview` multipart part. */
export interface PtiPriorReviewInput {
  inspectionId: string;
  dispositions: { defectId: string; disposition: PtiPriorReviewDisposition }[];
}

export function isPtiPriorReviewDisposition(
  value: string
): value is PtiPriorReviewDisposition {
  return (PTI_PRIOR_REVIEW_DISPOSITIONS as readonly string[]).includes(value);
}

function asPtiDefectStatus(value: string): PtiDefectStatus {
  if (value === "Repaired") return "Repaired";
  if (value === "DeferredSafe") return "DeferredSafe";
  return "Open";
}

/**
 * Item label lookup across a template's sections. Resolved from the PRIOR
 * report's OWN template, so a defect raised against v1 content still reads as
 * a sentence under a v2 client instead of a raw key.
 */
export function ptiItemLabelIndex(
  sections: PtiChecklistSectionDef[]
): Map<string, { label: string; trailerScoped: boolean }> {
  const index = new Map<string, { label: string; trailerScoped: boolean }>();
  for (const section of sections) {
    for (const item of section.items) {
      index.set(`${section.key}:${item.key}`, {
        label: item.label,
        trailerScoped: isPtiTrailerScopedItem(item),
      });
    }
  }
  return index;
}

/** The shape `ptiLastInspectionsForOptions` reads out of Prisma. */
export interface PtiPriorInspectionRow {
  id: string;
  type: string;
  truckId: string | null;
  trailerId: string | null;
  shiftDate: Date;
  completedAt: Date;
  safeToOperate: boolean;
  driver: { name: string | null } | null;
  template: { sections: unknown } | null;
  defects: {
    id: string;
    sectionKey: string;
    itemKey: string;
    severity: string;
    status: string;
    note: string | null;
    resolvedAt: Date | null;
    resolutionNote: string | null;
  }[];
}

const PRIOR_INSPECTION_SELECT = {
  id: true,
  type: true,
  truckId: true,
  trailerId: true,
  shiftDate: true,
  completedAt: true,
  safeToOperate: true,
  driver: { select: { name: true } },
  template: { select: { sections: true } },
  defects: {
    select: {
      id: true,
      sectionKey: true,
      itemKey: true,
      severity: true,
      status: true,
      note: true,
      resolvedAt: true,
      resolutionNote: true,
    },
  },
} as const;

function driverName(driver: PtiPriorInspectionRow["driver"]): string {
  const name = driver?.name?.trim() ?? "";
  return name.length > 0 ? name : "Driver";
}

/**
 * Project one prior report for the review gate, applying 49 CFR 396.13(c):
 * "the driver need not sign for defects on a towed unit that is no longer
 * part of the vehicle combination". Only defects whose TEMPLATE ITEM is
 * trailer-scoped are dropped, and only when the towed unit actually changed —
 * under-filtering merely shows one extra row to confirm, while
 * over-filtering hides a defect the law says the driver must review.
 */
export function projectPtiPriorInspection(
  row: PtiPriorInspectionRow,
  today: PtiPriorLookupTarget
): MobilePtiLastInspection {
  const labels = ptiItemLabelIndex(
    (row.template?.sections ?? []) as PtiChecklistSectionDef[]
  );
  const sameTrailer = row.trailerId === today.trailerId;
  const defects: MobilePtiPriorDefect[] = [];
  for (const defect of row.defects) {
    const key = `${defect.sectionKey}:${defect.itemKey}`;
    const meta = labels.get(key);
    if (!sameTrailer && meta?.trailerScoped) continue;
    defects.push({
      id: defect.id,
      sectionKey: defect.sectionKey,
      itemKey: defect.itemKey,
      label: meta?.label ?? defect.itemKey,
      // A v1 defect reviewed under v2 (or a car-haul defect under a hotshot
      // template) has NO row in today's walk to carry forward into. The gate
      // still shows it — 396.13 requires the review — but as an
      // acknowledgement, not a pre-filled Fail.
      onTodaysChecklist: today.todayItemKeys.has(key),
      severity: isPtiDefectSeverity(defect.severity) ? defect.severity : "Minor",
      status: asPtiDefectStatus(defect.status),
      note: defect.note,
      resolvedAt: defect.resolvedAt ? defect.resolvedAt.toISOString() : null,
      resolutionNote: defect.resolutionNote,
    });
  }
  return {
    id: row.id,
    type: (row.type === "PostTrip" ? "PostTrip" : "PreTrip") as PtiType,
    shiftDate: toDayStringUTC(row.shiftDate),
    completedAt: row.completedAt.toISOString(),
    driverName: driverName(row.driver),
    safeToOperate: row.safeToOperate,
    defects,
  };
}

/** Is this rig grounded by a defect the carrier has NOT yet certified? The
 *  dead-end guard (C-26): an Open OutOfService defect on the last report means
 *  the shop, not dispatch, is the fix — and the option must not be offered
 *  even if someone flipped Truck.status back to Active by hand. */
export function ptiPriorGroundsRig(prior: MobilePtiLastInspection | null): boolean {
  return (
    prior !== null &&
    prior.defects.some(
      (defect) => defect.severity === "OutOfService" && defect.status === "Open"
    )
  );
}

/** 396.13(b): review is required only when the previous report LISTED
 *  defects — after the 396.13(c) filter, so a driver is never gated on a
 *  defect that legally does not apply to today's combination. */
export function ptiReviewRequired(prior: MobilePtiLastInspection | null): boolean {
  return prior !== null && prior.defects.length > 0;
}

/**
 * The last completed report per rig. Keyed by `truckId` — the report belongs
 * to the EQUIPMENT (396.11/396.13), not to the person, so another driver's
 * report on the same truck is exactly the one this driver must review.
 * One indexed query per distinct truck (`@@index([orgId, truckId, shiftDate])`).
 */
export async function ptiLastInspectionsForOptions(
  orgId: string,
  targets: readonly PtiPriorLookupTarget[],
  tx: Db
): Promise<Map<string, MobilePtiLastInspection>> {
  const byTruck = new Map<string, PtiPriorLookupTarget>();
  for (const target of targets) {
    if (!byTruck.has(target.truckId)) byTruck.set(target.truckId, target);
  }
  const results = new Map<string, MobilePtiLastInspection>();
  await Promise.all(
    [...byTruck.entries()].map(async ([truckId, target]) => {
      const row = await tx.ptiInspection.findFirst({
        where: {
          orgId,
          truckId,
          // prisma-not-ok: status is NOT NULL (default "Completed") — no NULL
          // rows dropped (C-1). "Completed" positively, not `not: Voided`,
          // because a retracted report is not a report.
          status: "Completed",
        },
        select: PRIOR_INSPECTION_SELECT,
        orderBy: [{ shiftDate: "desc" }, { completedAt: "desc" }, { createdAt: "desc" }],
      });
      if (!row) return;
      results.set(
        truckId,
        projectPtiPriorInspection(row as unknown as PtiPriorInspectionRow, target)
      );
    })
  );
  return results;
}

export type PtiPriorReviewValidation =
  | { ok: true; dispositions: { defectId: string; disposition: PtiPriorReviewDisposition }[] }
  | { ok: false; issues: string[] };

/**
 * PURE business validation of a posted review against the prior report's real
 * defect rows and today's answers. Total — never throws.
 *
 * Refusals:
 *  - a disposition naming a defect that is not on the reviewed report
 *    (a wrong-report or cross-tenant id);
 *  - the same defect dispositioned twice;
 *  - `StillPresent` whose section/item is NOT marked Fail in today's grid —
 *    the whole point of the gate is that a carried-forward defect appears in
 *    today's report, so the two halves of the record must agree.
 *
 * NOT enforced: totality. An old client that dispositions only some defects
 * still submits; the gate's "Confirm" default means the missing ones read as
 * unreviewed, not as cleared, and a driver can never clear a defect anyway
 * (only the carrier certifies, 396.11(a)(3)).
 */
export function validatePtiPriorReview(
  input: PtiPriorReviewInput,
  priorDefects: readonly { id: string; sectionKey: string; itemKey: string }[],
  todayItems: readonly { sectionKey: string; itemKey: string; result: string }[],
  todayItemKeys: ReadonlySet<string>
): PtiPriorReviewValidation {
  const known = new Map(priorDefects.map((defect) => [defect.id, defect]));
  const failedToday = new Set(
    todayItems
      .filter((item) => item.result === "Fail")
      .map((item) => `${item.sectionKey}:${item.itemKey}`)
  );

  const issues: string[] = [];
  const seen = new Set<string>();
  const dispositions: { defectId: string; disposition: PtiPriorReviewDisposition }[] = [];

  for (const entry of input.dispositions) {
    const defect = known.get(entry.defectId);
    if (!defect) {
      issues.push(`Unknown prior defect: ${entry.defectId}`);
      continue;
    }
    if (seen.has(entry.defectId)) {
      issues.push(`Duplicate disposition for prior defect: ${entry.defectId}`);
      continue;
    }
    seen.add(entry.defectId);
    const key = `${defect.sectionKey}:${defect.itemKey}`;
    // The Fail is demanded ONLY when today's template still HAS the item.
    // A defect raised under a retired generation — or on the other equipment
    // type — cannot be marked Fail today because there is no row to mark, and
    // refusing it would fail the WHOLE submission of a driver who did nothing
    // wrong. Such a disposition is recorded as an acknowledgement instead:
    // the certification still says he read it, which is what 396.13 asks for.
    if (
      entry.disposition === "StillPresent" &&
      todayItemKeys.has(key) &&
      !failedToday.has(key)
    ) {
      issues.push(
        `${key} was carried forward as still present, ` +
          `so today's inspection must mark it Fail`
      );
      continue;
    }
    dispositions.push({ defectId: entry.defectId, disposition: entry.disposition });
  }

  return issues.length > 0 ? { ok: false, issues } : { ok: true, dispositions };
}

/** Prior-report rows submitPti needs to validate a posted review. Scoped to
 *  the org AND to the truck today's inspection is for: a review may only cite
 *  a report on the same rig. */
export async function loadPtiPriorReviewTarget(
  orgId: string,
  priorInspectionId: string,
  truckId: string,
  tx: Db
): Promise<{
  id: string;
  templateId: string;
  defects: { id: string; sectionKey: string; itemKey: string }[];
} | null> {
  const row = await tx.ptiInspection.findFirst({
    where: {
      id: priorInspectionId,
      orgId,
      truckId,
      // prisma-not-ok: status is NOT NULL (default "Completed").
      status: "Completed",
    },
    select: {
      id: true,
      templateId: true,
      defects: { select: { id: true, sectionKey: true, itemKey: true } },
    },
  });
  return row ?? null;
}
