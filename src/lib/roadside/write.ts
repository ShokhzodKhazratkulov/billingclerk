import "server-only";
/**
 * THE single writer for RoadsideInspection/RoadsideViolation (ARCH-SPEC-tree2
 * §5.1; enforced by the NO_DIRECT_ROADSIDE_WRITE lint selector in
 * eslint.config.mjs and by roadside-single-writer.test.ts). Every function
 * takes the caller's `tx` (never opens its own transaction — the
 * compliance/write.ts composition) and an `orgId`, and returns a typed
 * `{ ok: true, … } | { ok: false, refusal }` union; routes map `refusal.status`.
 *
 * LOCK ORDER (C-57) — one canonical order, coarsest first, no conditional
 * acquisition: the RoadsideInspection row (`SELECT … FOR UPDATE`, the ONLY
 * FOR UPDATE in this module — roadside-lock-order.test.ts counts it) ->
 * RoadsideViolation rows (delegate writes) -> the rollup UPDATE on the
 * already-locked inspection row. No advisory lock, no Driver/Truck/Trailer
 * lock: subjects are RESOLVED by plain findFirst (MVCC read; the composite FK
 * is the backstop and a subject deleted mid-flight surfaces as 23503 ->
 * the route's 409 subject-gone, never a 500).
 *
 * F11: in the referential-integrity sense a cycle IS possible (an INSERT that
 * sets driverId takes FOR KEY SHARE on Driver; DELETE /api/drivers holds FOR
 * UPDATE on Driver and its RESTRICT check needs KEY SHARE on an inspection
 * row held FOR UPDATE here -> 40P01). Benign — the route maps it to 503 on
 * one side of an operation that would have 409'd; do NOT "fix" it by locking
 * Driver here. C-2: the rollup columns are written ONLY from
 * deriveInspectionRollup (recomputeRollup, the one call site, C-17). C-7: every
 * caught unique violation sits under a SAVEPOINT written BEFORE its try. F10:
 * the ONE place a "YYYY-MM-DD" string becomes a Date (parseDateDayStrict) —
 * Prisma 7 rejects a bare day string for a DateTime argument (measured).
 */
import type { Prisma, RoadsideInspection, RoadsideViolation } from "@prisma/client";
import { parseDateDayStrict } from "@/lib/date-utils";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { INT32_MAX, deriveInspectionRollup, wouldOverflow } from "./derive";
import {
  levelRequiresDriver,
  MAX_ROADSIDE_VIOLATIONS,
  nextStatus,
  violationsMutable,
  type RoadsideStatus,
  type RoadsideTransition,
} from "./vocabulary";
import type {
  RoadsideInspectionCreateInput,
  RoadsideInspectionUpdateInput,
  RoadsideViolationCreateInput,
  RoadsideViolationUpdateInput,
} from "./validation";

/** The closed refusal vocabulary (§5.1) with its HTTP status — declared ONCE
 *  here so seven routes never each re-list the mapping (C-17). */
export const ROADSIDE_REFUSAL_STATUS = {
  "not-found": 404,
  "driver-not-found": 404,
  "co-driver-not-found": 404,
  "truck-not-found": 404,
  "trailer-not-found": 404,
  "trip-not-found": 404,
  "load-not-found": 404,
  "driver-required": 422,
  "co-driver-equals-driver": 422,
  "report-number-active": 409,
  "violations-frozen": 409,
  "illegal-transition": 409,
  "nothing-to-certify": 422,
  "uncorrected-violations": 422,
  "close-needs-certification": 422,
  "archived": 409,
  "not-archived": 409,
  "report-number-conflict": 409,
  "subject-gone": 409,
  "header-frozen": 409,
  "fine-total-overflow": 422,
  "violation-limit-reached": 422,
  // A correction note describes a correction that happened on a date; the
  // DB CHECK (RoadsideViolation_correction_check) is the backstop, this is
  // the refusal that RETURNS something (C-26).
  "correction-date-required": 422,
} as const;
export type RoadsideRefusalCode = keyof typeof ROADSIDE_REFUSAL_STATUS;

export interface RoadsideRefusal {
  code: RoadsideRefusalCode;
  status: number;
  detail?: Record<string, unknown>;
}
type Refused = { ok: false; refusal: RoadsideRefusal };
export type InspectionResult = { ok: true; inspection: RoadsideInspection } | Refused;
/** The pre-transition stamp, read under the lock: the ONE audit row that
 *  destroys a certification (reopen) must say whose it was (panel L3-F1). */
export interface TransitionBefore {
  status: string;
  correctedAt: Date | null;
  certifiedByEmail: string | null;
  certificationNote: string | null;
}
export type TransitionResult = { ok: true; inspection: RoadsideInspection; before: TransitionBefore } | Refused;
export type ViolationResult =
  | { ok: true; violation: RoadsideViolation; before: RoadsideViolation | null; inspection: RoadsideInspection }
  | Refused;
export type RemoveViolationResult = { ok: true; removed: RoadsideViolation; inspection: RoadsideInspection } | Refused;
export type ReportFileResult =
  | { ok: true; inspection: RoadsideInspection; previousFileKey: string | null; previousFilename: string | null }
  | Refused;

function refuse(code: RoadsideRefusalCode, detail?: Record<string, unknown>): Refused {
  return { ok: false, refusal: { code, status: ROADSIDE_REFUSAL_STATUS[code], detail } };
}

/** Lock order step 1 — the ONLY FOR UPDATE in this module. `archivedAt` is
 *  checked AFTER the lock, in code: an archived row must still be lockable so
 *  restore serialises against a concurrent re-create of its report number. */
async function lockInspection(tx: Prisma.TransactionClient, orgId: string, id: string) {
  const rows = await tx.$queryRaw<RoadsideInspection[]>`
    SELECT * FROM "RoadsideInspection"
    WHERE "orgId" = ${orgId} AND "id" = ${id}
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

type SubjectIds = Pick<RoadsideInspectionUpdateInput, "driverId" | "coDriverId" | "truckId" | "trailerId" | "tripId" | "loadId">;

/**
 * C-6: every foreign id present is re-scoped by orgId BEFORE any write. A
 * cross-org id and a non-existent id are indistinguishable (404, never 403).
 * Liveness: `archivedAt: null` for Truck/Trailer (fleet/route.ts: the ONLY
 * liveness signal); none for Driver (an Inactive driver can be inspected —
 * the report is history); none for Trip/Load. The FK is the backstop for a
 * non-bypass writer; THIS is the only control for a BYPASSRLS one (§12.2).
 */
async function resolveSubjects(tx: Prisma.TransactionClient, orgId: string, ids: SubjectIds): Promise<Refused | null> {
  const one = { select: { id: true } } as const;
  if (ids.driverId && !(await tx.driver.findFirst({ where: { id: ids.driverId, orgId }, ...one }))) {
    return refuse("driver-not-found");
  }
  if (ids.coDriverId && !(await tx.driver.findFirst({ where: { id: ids.coDriverId, orgId }, ...one }))) {
    return refuse("co-driver-not-found");
  }
  if (ids.truckId && !(await tx.truck.findFirst({ where: { id: ids.truckId, orgId, archivedAt: null }, ...one }))) {
    return refuse("truck-not-found");
  }
  if (ids.trailerId && !(await tx.trailer.findFirst({ where: { id: ids.trailerId, orgId, archivedAt: null }, ...one }))) {
    return refuse("trailer-not-found");
  }
  if (ids.tripId && !(await tx.trip.findFirst({ where: { id: ids.tripId, orgId }, ...one }))) {
    return refuse("trip-not-found");
  }
  if (ids.loadId && !(await tx.load.findFirst({ where: { id: ids.loadId, orgId }, ...one }))) {
    return refuse("load-not-found");
  }
  return null;
}

/** Day-grain conversion site (F10). The input has already passed
 *  validation.ts's dayString refine, so a null here is a programming error. */
function dayToDate(value: string): Date {
  const parsed = parseDateDayStrict(value);
  if (!parsed) throw new Error(`roadside write: expected a validated YYYY-MM-DD day, got ${JSON.stringify(value)}`);
  return parsed;
}
function optionalDayToDate(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return dayToDate(value);
}

export async function createInspection(
  tx: Prisma.TransactionClient,
  orgId: string,
  input: RoadsideInspectionCreateInput
): Promise<InspectionResult> {
  const missing = await resolveSubjects(tx, orgId, input);
  if (missing) return missing;
  // zod already refuses this; the writer's own guarantee so a second caller
  // cannot skip it. RoadsideInspection_driver_required_check is the backstop.
  if (levelRequiresDriver(input.level) && !input.driverId) return refuse("driver-required");
  const { inspectionDate, ...header } = input;
  // The rollup starts at the DERIVED value for zero violations — the same
  // authority, never literals.
  const rollup = deriveInspectionRollup([]);
  await tx.$executeRaw`SAVEPOINT roadside_create`;
  try {
    const inspection = await tx.roadsideInspection.create({
      data: { ...header, inspectionDate: dayToDate(inspectionDate), orgId, status: "Open", ...rollup },
    });
    await tx.$executeRaw`RELEASE SAVEPOINT roadside_create`;
    return { ok: true, inspection };
  } catch (error) {
    // The partial-unique race (two tabs entering one report number), isolated
    // by the SAVEPOINT so the caller's transaction stays usable (C-7).
    if (isUniqueViolation(error)) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT roadside_create`;
      return refuse("report-number-active", { reportNumber: input.reportNumber });
    }
    throw error;
  }
}

export async function updateInspectionHeader(
  tx: Prisma.TransactionClient,
  orgId: string,
  id: string,
  patch: RoadsideInspectionUpdateInput
): Promise<InspectionResult> {
  const row = await lockInspection(tx, orgId, id);
  if (!row) return refuse("not-found");
  if (row.archivedAt) return refuse("archived");
  // F1 / C-30: a certified or closed report's IDENTITY (driver, number, date,
  // level, unit) is what the stamp certified. Reopen (admin) is the path.
  if (!violationsMutable(row.status as RoadsideStatus)) return refuse("header-frozen", { status: row.status });
  const missing = await resolveSubjects(tx, orgId, patch);
  if (missing) return missing;
  const level = patch.level ?? row.level;
  const driverId = patch.driverId === undefined ? row.driverId : patch.driverId;
  const coDriverId = patch.coDriverId === undefined ? row.coDriverId : patch.coDriverId;
  if (levelRequiresDriver(level) && !driverId) return refuse("driver-required");
  if (coDriverId && coDriverId === driverId) return refuse("co-driver-equals-driver");
  const { inspectionDate, ...rest } = patch;
  await tx.$executeRaw`SAVEPOINT roadside_update_header`;
  try {
    // Field-granular: only present keys are written (D-4 — a same-field race
    // is last-writer-wins by design). The zod output cannot contain status,
    // the rollup, the stamp, the pointer or the tombstone (.strict()).
    const inspection = await tx.roadsideInspection.update({
      where: { orgId_id: { orgId, id } },
      data: { ...rest, inspectionDate: inspectionDate === undefined ? undefined : dayToDate(inspectionDate) },
    });
    await tx.$executeRaw`RELEASE SAVEPOINT roadside_update_header`;
    return { ok: true, inspection };
  } catch (error) {
    if (isUniqueViolation(error)) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT roadside_update_header`;
      return refuse("report-number-active", { reportNumber: patch.reportNumber ?? row.reportNumber });
    }
    throw error;
  }
}

/** Lock order step 3 — the ONE server call site of deriveInspectionRollup
 *  (C-17). Runs after every violation write, inside the same transaction.
 *  Postgres computes the sum/OOS predicate and returns one constant-size
 *  summary row; no mutation materializes the full child collection while it
 *  holds the inspection lock. The loser of two concurrent adds re-reads after
 *  the winner's COMMIT (READ COMMITTED per-statement snapshot — never pass
 *  isolationLevel: "RepeatableRead" to withOrg on a roadside write). */
async function recomputeRollup(tx: Prisma.TransactionClient, orgId: string, inspectionId: string) {
  const totals = await tx.roadsideViolation.aggregate({
    where: { orgId, inspectionId },
    _sum: { fineCents: true },
  });
  const outOfServiceCount = await tx.roadsideViolation.count({
    where: { orgId, inspectionId, outOfService: true },
  });
  const rows = [{
    outOfService: outOfServiceCount > 0,
    fineCents: totals._sum.fineCents ?? 0,
  }];
  const rollup = deriveInspectionRollup(rows);
  return tx.roadsideInspection.update({ where: { orgId_id: { orgId, id: inspectionId } }, data: rollup });
}

/** Steps 1+2 shared by the three violation writers: lock, liveness, freeze. */
async function lockMutableInspection(tx: Prisma.TransactionClient, orgId: string, inspectionId: string) {
  const row = await lockInspection(tx, orgId, inspectionId);
  if (!row) return refuse("not-found");
  if (row.archivedAt) return refuse("archived");
  // C-30: a certified stamp can never be restated by a later line edit.
  if (!violationsMutable(row.status as RoadsideStatus)) return refuse("violations-frozen", { status: row.status });
  return row;
}

export async function addViolation(
  tx: Prisma.TransactionClient,
  orgId: string,
  inspectionId: string,
  input: RoadsideViolationCreateInput
): Promise<ViolationResult> {
  const row = await lockMutableInspection(tx, orgId, inspectionId);
  if ("ok" in row) return row;
  const violationCount = await tx.roadsideViolation.count({
    where: { orgId, inspectionId },
  });
  if (violationCount >= MAX_ROADSIDE_VIOLATIONS) {
    return refuse("violation-limit-reached", {
      count: violationCount,
      max: MAX_ROADSIDE_VIOLATIONS,
    });
  }
  // F6: an input the wire accepts must never 500 — refuse the Int32 cross
  // BEFORE any write; derive.ts's own throw is the corrupt-column backstop.
  if (wouldOverflow(row.totalFineCents, 0, input.fineCents)) {
    return refuse("fine-total-overflow", { totalFineCents: row.totalFineCents, maxCents: INT32_MAX });
  }
  const { correctedAt, ...rest } = input;
  const violation = await tx.roadsideViolation.create({
    data: { ...rest, correctedAt: optionalDayToDate(correctedAt) ?? null, orgId, inspectionId },
  });
  const inspection = await recomputeRollup(tx, orgId, inspectionId);
  return { ok: true, violation, before: null, inspection };
}

export async function updateViolation(
  tx: Prisma.TransactionClient,
  orgId: string,
  inspectionId: string,
  violationId: string,
  patch: RoadsideViolationUpdateInput
): Promise<ViolationResult> {
  const row = await lockMutableInspection(tx, orgId, inspectionId);
  if ("ok" in row) return row;
  // Read under the lock: the current fine is what the overflow pre-check
  // replaces, and a foreign/wrong-inspection violation id is a 404.
  const before = await tx.roadsideViolation.findFirst({ where: { id: violationId, orgId, inspectionId } });
  if (!before) return refuse("not-found");
  if (patch.fineCents !== undefined && wouldOverflow(row.totalFineCents, before.fineCents, patch.fineCents)) {
    return refuse("fine-total-overflow", { totalFineCents: row.totalFineCents, maxCents: INT32_MAX });
  }
  const correctedAt = patch.correctedAt === undefined ? before.correctedAt : optionalDayToDate(patch.correctedAt);
  const correctionNote = patch.correctionNote === undefined ? before.correctionNote : patch.correctionNote;
  if (correctionNote && !correctedAt) return refuse("correction-date-required");
  const { correctedAt: _day, ...rest } = patch;
  void _day;
  const res = await tx.roadsideViolation.updateMany({
    where: { id: violationId, orgId, inspectionId },
    data: { ...rest, correctedAt },
  });
  if (res.count === 0) return refuse("not-found");
  const violation = await tx.roadsideViolation.findFirstOrThrow({ where: { id: violationId, orgId, inspectionId } });
  const inspection = await recomputeRollup(tx, orgId, inspectionId);
  return { ok: true, violation, before, inspection };
}

export async function removeViolation(
  tx: Prisma.TransactionClient,
  orgId: string,
  inspectionId: string,
  violationId: string
): Promise<RemoveViolationResult> {
  const row = await lockMutableInspection(tx, orgId, inspectionId);
  if ("ok" in row) return row;
  const removed = await tx.roadsideViolation.findFirst({ where: { id: violationId, orgId, inspectionId } });
  if (!removed) return refuse("not-found");
  const res = await tx.roadsideViolation.deleteMany({ where: { id: violationId, orgId, inspectionId } });
  if (res.count === 0) return refuse("not-found");
  const inspection = await recomputeRollup(tx, orgId, inspectionId);
  return { ok: true, removed, inspection };
}

/**
 * The three transitions. Legality is nextStatus() and ONLY nextStatus() — no
 * literal status comparison in this function (roadside-lock-order.test.ts
 * scans for one). The write is ONE conditional updateMany whose WHERE
 * carries the FROM status (C-2/C-7 single-use, the inspection.ts pattern),
 * so the check+write is atomic even if a future caller forgets the lock.
 */
export async function transitionInspection(
  tx: Prisma.TransactionClient,
  orgId: string,
  id: string,
  action: RoadsideTransition,
  actorEmail: string | null,
  note?: string | null
): Promise<TransitionResult> {
  const row = await lockInspection(tx, orgId, id);
  if (!row) return refuse("not-found");
  if (row.archivedAt) return refuse("archived");
  const from = row.status as RoadsideStatus;
  const to = nextStatus(from, action);
  if (to === null) return refuse("illegal-transition", { from, action });
  const violationCount = await tx.roadsideViolation.count({
    where: { orgId, inspectionId: id },
  });
  if (action === "certify") {
    if (violationCount === 0) return refuse("nothing-to-certify");
    const uncorrected = await tx.roadsideViolation.count({
      where: { orgId, inspectionId: id, correctedAt: null },
    });
    if (uncorrected > 0) return refuse("uncorrected-violations", { count: uncorrected });
  }
  // close from the mutable (Open) state with violations present needs the
  // certification first; from CorrectionCertified there is no precondition.
  if (action === "close" && violationsMutable(from) && violationCount > 0) {
    return refuse("close-needs-certification", { count: violationCount });
  }
  const now = new Date();
  // reopen CLEARS the stamp: RoadsideInspection_certification_stamp_check
  // forbids a stamp on an Open row (C-30) — the DB refuses a reopen that
  // forgets, as 23514 -> the route's stamp-invariant 409.
  const data =
    action === "certify"
      ? { status: to, correctedAt: now, certifiedByEmail: actorEmail, certificationNote: note ?? null }
      : action === "reopen"
        ? { status: to, correctedAt: null, certifiedByEmail: null, certificationNote: null }
        : { status: to };
  const res = await tx.roadsideInspection.updateMany({
    where: { id, orgId, status: from, archivedAt: null },
    data,
  });
  if (res.count !== 1) return refuse("illegal-transition", { from, action });
  const inspection = await tx.roadsideInspection.findFirstOrThrow({ where: { id, orgId } });
  return {
    ok: true,
    inspection,
    before: { status: from, correctedAt: row.correctedAt, certifiedByEmail: row.certifiedByEmail, certificationNote: row.certificationNote },
  };
}

/** Archive: the tombstone. Violations are NOT touched — the history is the
 *  retention artefact. */
export async function archiveInspection(tx: Prisma.TransactionClient, orgId: string, id: string): Promise<InspectionResult> {
  const row = await lockInspection(tx, orgId, id);
  if (!row) return refuse("not-found");
  if (row.archivedAt) return refuse("archived");
  await tx.roadsideInspection.updateMany({ where: { id, orgId, archivedAt: null }, data: { archivedAt: new Date() } });
  const inspection = await tx.roadsideInspection.findFirstOrThrow({ where: { id, orgId } });
  return { ok: true, inspection };
}

/** Restore: the inverse. The report number may have been re-used while this
 *  row sat archived — the partial unique then raises 23505, classified as
 *  report-number-active under a SAVEPOINT (the restoreSlot G1 lesson). */
export async function restoreInspection(tx: Prisma.TransactionClient, orgId: string, id: string): Promise<InspectionResult> {
  const row = await lockInspection(tx, orgId, id);
  if (!row) return refuse("not-found");
  if (!row.archivedAt) return refuse("not-archived");
  await tx.$executeRaw`SAVEPOINT roadside_restore`;
  try {
    // C-1: `{ not: null }` on a nullable column is the trap; `NOT: { archivedAt:
    // null }` renders as IS NOT NULL — "is archived" is exactly the predicate.
    await tx.roadsideInspection.updateMany({
      where: { id, orgId, NOT: { archivedAt: null } },
      data: { archivedAt: null },
    });
    await tx.$executeRaw`RELEASE SAVEPOINT roadside_restore`;
  } catch (error) {
    if (isUniqueViolation(error)) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT roadside_restore`;
      return refuse("report-number-active", { reportNumber: row.reportNumber });
    }
    throw error;
  }
  const inspection = await tx.roadsideInspection.findFirstOrThrow({ where: { id, orgId } });
  return { ok: true, inspection };
}

/** The report scan pointer, SERVER-MINTED by the route. Returns the PREVIOUS
 *  key + filename so the route can delete the old object AFTER the
 *  transaction commits (compensation is never held under a lock) and log
 *  what was replaced. Panel L1-F1: the scan is FROZEN EVIDENCE off-Open like
 *  the header — a certified/closed report's scan cannot be swapped away;
 *  reopen (admin) is the path (header-frozen, C-30). */
export async function setReportFile(
  tx: Prisma.TransactionClient,
  orgId: string,
  id: string,
  file: { fileKey: string; filename: string }
): Promise<ReportFileResult> {
  const row = await lockInspection(tx, orgId, id);
  if (!row) return refuse("not-found");
  if (row.archivedAt) return refuse("archived");
  if (!violationsMutable(row.status as RoadsideStatus)) return refuse("header-frozen", { status: row.status });
  const inspection = await tx.roadsideInspection.update({
    where: { orgId_id: { orgId, id } },
    data: { reportFileKey: file.fileKey, reportFilename: file.filename },
  });
  return { ok: true, inspection, previousFileKey: row.reportFileKey, previousFilename: row.reportFilename };
}
