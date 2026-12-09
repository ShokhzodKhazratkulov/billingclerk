/** Driver collection evidence at COP pickup or COD delivery. SERVER-ONLY.
 * Each load has one obligation and one amendable attestation. Immutable command
 * receipts protect retries. A report never posts a Payment or driver recovery;
 * office evidence review and accounting remain separate actions.
 */
import "server-only";
import { z } from "zod";
import { collectionOutcomeError, collectionStageForMethod, isDriverCollectionMethod, COLLECTION_INSTRUMENTS } from "@/lib/collection-method";
import { COLLECTION_SELECT, PROMPT_SELECT, ceilingFor, project, type CollectionRow } from "./cod-read";
export { readCodPrompt, type CodPromptResult } from "./cod-read";
import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { logAction } from "@/lib/audit";
import { isCodOutcome } from "@/lib/cod-outcome";
import type { MobileContext } from "@/lib/mobile/context";
import type {
  MobileCodCollection,
  MobileCodTripScope,
} from "@/lib/mobile/cod-contract";
import { isFinalLoadDeliveryMovement } from "@/lib/mobile/trip-cod-eligibility";
import { requireTripWritesEnabledTx } from "@/lib/trips/settings";

type Db = Prisma.TransactionClient;

/**
 * This command's name in `MobileFinanceCommand`.
 *
 * That table's `command` column is what keeps two different money commands from
 * absorbing each other's keys — a `mark-paid` requestId replayed at this route
 * is an `idempotency_collision`, not a COD report.
 */
const COD_LEDGER_COMMAND = "cod-report";

export const mobileCodReportSchema = z.object({
  requestId: z
    .string()
    .min(8, "requestId must be at least 8 characters")
    .max(128, "requestId is too long")
    .regex(/^[A-Za-z0-9._:-]+$/, "requestId contains unsupported characters"),
  /** Integer cents. Zero IS allowed — "collected nothing" is a real outcome and
   *  must be reportable; refusing it would push the driver to report nothing at
   *  all, which is the ambiguity this whole record exists to remove. */
  amountCents: z
    .number()
    .int("amountCents must be integer cents")
    .nonnegative("Collected cash cannot be negative"),
  outcome: z.string().refine(isCodOutcome, "Unknown COD outcome"),
  collectedOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "collectedOn must be YYYY-MM-DD"),
  note: z.string().trim().max(500).optional(),
  collectionStage: z.enum(['Pickup', 'Delivery']).optional(),
  expectedDueCents: z.number().int().nonnegative().optional(),
  paymentInstrument: z.enum(COLLECTION_INSTRUMENTS).optional(),
  paymentReference: z.string().trim().max(200).optional(),
  collectedAt: z.string().datetime({ offset: true }).optional(),
  tripScope: z
    .object({
      tripId: z.string().trim().min(1).max(191),
      stopId: z.string().trim().min(1).max(191),
      movementId: z.string().trim().min(1).max(191),
    })
    .strict()
    .nullable()
    .optional(),
});

export type MobileCodReportInput = z.infer<typeof mobileCodReportSchema>;

export type CodReportResult =
  | { ok: true; replayed: boolean; collection: MobileCodCollection }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "not_cod" }
  | { ok: false; reason: "amount_unknown" }
  | { ok: false; reason: "outcome_mismatch"; message: string }
  | { ok: false; reason: "due_changed"; dueCents: number }
  | { ok: false; reason: "not_assigned" }
  | { ok: false; reason: "exceeds_ceiling"; ceilingCents: number }
  | { ok: false; reason: "detail_required" }
  | { ok: false; reason: "scope_conflict" }
  | { ok: false; reason: "idempotency_collision" };

function sameTripScope(
  left: MobileCodTripScope | null | undefined,
  right: MobileCodTripScope | null | undefined
): boolean {
  if (!left || !right) return !left && !right;
  return (
    left.tripId === right.tripId &&
    left.stopId === right.stopId &&
    left.movementId === right.movementId
  );
}

function dayToUtcDate(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/**
 * File or amend the COD field report for one load.
 *
 * Idempotent on `requestId`, and upsert-shaped on `(orgId, loadId)`: a
 * correction re-states the single row rather than appending a second,
 * conflicting claim about the same cash.
 */
export async function reportCodCollection(
  actor: MobileContext,
  loadId: string,
  input: MobileCodReportInput,
  metadata: { ip?: string; userAgent?: string },
  tx: Db,
  now: Date = new Date()
): Promise<CodReportResult> {
  // "other" with no detail says nothing in an audit trail — the same rule
  // `codOutcomeReason` enforces for the web COD editor.
  if (input.outcome === "other" && (input.note?.trim().length ?? 0) < 3) {
    return { ok: false, reason: "detail_required" };
  }

  const lockKey = `${actor.orgId}:cod:${input.requestId}`;
  await takeAdvisoryXactLock(tx, lockKey);

  /*
   * THE LEDGER, and it is a fix rather than a refactor.
   *
   * The idempotency key used to live only on `CodCollection.requestId`, a
   * column with no unique index, and — decisively — one the AMENDMENT path
   * overwrites: the `data` object below sets `requestId` on the update branch as
   * well as the create branch. So after a correction filed under R2, R1 is gone
   * from the row, and a replay of R1 finds nothing, falls through, and RE-APPLIES
   * THE STALE AMOUNT OVER THE AMENDMENT, returning `replayed: false` and
   * clearing `acknowledgedAt` a second time. The collision check could not fire,
   * because the lookup had already missed.
   *
   * That was survivable while every COD report was a foreground POST whose key
   * the screen rotated on success. It is not survivable against a durable
   * outbox, which exists precisely to re-send a request whose response was lost
   * — minutes or hours after the driver corrected it.
   *
   * `MobileFinanceCommand` already is this ledger: `@@unique([orgId, requestId])`,
   * `amountCents` beside `resultJson` "so a collision check can compare intent
   * without parsing JSON", and its own doc comment describing exactly this
   * contract for a phone on a flaky network. It was written for `mark-paid` and
   * used by nothing else. Reusing it needs NO migration.
   *
   * A ledger row is never rewritten, so R1 and R2 both keep their recorded
   * results and neither can clobber the other.
   */
  const ledger = await tx.mobileFinanceCommand.findFirst({
    where: { orgId: actor.orgId, requestId: input.requestId },
    select: { loadId: true, command: true, amountCents: true, resultJson: true },
  });
  if (ledger) {
    const recorded = JSON.parse(ledger.resultJson) as MobileCodCollection;
    // WIDER than the old check, which compared `loadId` and `amountCents` only.
    // A reused key carrying the same amount but a different outcome, day or note
    // was treated as a replay and the correction silently discarded — the exact
    // bug `expense-server.ts` fixed by comparing every business field.
    if (
      ledger.loadId !== loadId ||
      ledger.command !== COD_LEDGER_COMMAND ||
      ledger.amountCents !== input.amountCents ||
      recorded.outcome !== input.outcome ||
      recorded.collectedOn !== input.collectedOn ||
      (recorded.note ?? null) !== (input.note ?? null) ||
      (input.expectedDueCents !== undefined && recorded.collectionDueCents !== input.expectedDueCents) ||
      (recorded.collectionStage ?? 'Delivery') !== (input.collectionStage ?? 'Delivery') ||
      (recorded.paymentInstrument ?? null) !== (input.paymentInstrument ?? null) ||
      (recorded.paymentReference ?? null) !== (input.paymentReference ?? null) ||
      (recorded.collectedAt ?? null) !== (input.collectedAt ?? null) ||
      !sameTripScope(recorded.tripScope, input.tripScope)
    ) {
      return { ok: false, reason: "idempotency_collision" };
    }
    return { ok: true, replayed: true, collection: recorded };
  }

  /*
   * The pre-ledger path, kept for reports filed by an EARLIER build.
   *
   * Those rows carry a `requestId` and no ledger entry, and a phone that has
   * been offline across the upgrade may still replay one. Deleting this lookup
   * would let that replay re-apply as a fresh amendment.
   *
   * Strictly AFTER the ledger, so a key that exists in both is answered by the
   * ledger's recorded result rather than by whatever the row says today.
   */
  const replay = await tx.codCollection.findFirst({
    where: { orgId: actor.orgId, requestId: input.requestId },
    select: COLLECTION_SELECT,
  });
  if (replay) {
    const projected = project(replay as CollectionRow);
    if (
      replay.loadId !== loadId ||
      replay.amountCents !== input.amountCents ||
      projected.outcome !== input.outcome ||
      projected.collectedOn !== input.collectedOn ||
      (projected.note ?? null) !== (input.note ?? null) ||
      (input.expectedDueCents !== undefined && projected.collectionDueCents !== input.expectedDueCents) ||
      (projected.collectionStage ?? 'Delivery') !== (input.collectionStage ?? 'Delivery') ||
      (projected.paymentInstrument ?? null) !== (input.paymentInstrument ?? null) ||
      (projected.paymentReference ?? null) !== (input.paymentReference ?? null) ||
      (projected.collectedAt ?? null) !== (input.collectedAt ?? null) ||
      !sameTripScope(projected.tripScope, input.tripScope)
    ) {
      return { ok: false, reason: "idempotency_collision" };
    }
    return { ok: true, replayed: true, collection: projected };
  }

  const tripScope = input.tripScope ?? null;

  /*
   * Canonical lock order: Trip FEATURE advisory -> Driver -> Order -> Load ->
   * Trip advisory.
   *
   * The org-wide `trip-feature:<orgId>` advisory lock is the coarsest lock any
   * Trip-touching writer takes, so it goes FIRST. Every dispatcher Trip route
   * takes it in `requireTripWritesEnabledTx` before touching a row, and
   * `withOrg` holds locks to commit. This path used to take it AFTER its
   * Driver/Order/Load row locks, so a driver filing a Trip-scoped COD report
   * while a dispatcher added or removed that same load's Trip membership formed
   * an ABBA cycle (`api/trips/[id]/loads/route.ts` gate -> `membership.ts`
   * Order/Load rows, versus rows here -> gate) and PostgreSQL killed one of the
   * two transactions.
   *
   * The DECISION to take it depends only on `input.tripScope`, which is known
   * before any lock, so nothing interleaves: a Trip-scoped report gates first,
   * a Direct report never gates at all. The per-trip advisory stays AFTER the
   * rows, matching the other two Trip-scoped mobile writers
   * (`api/mobile/v1/inspections/route.ts` and `inspection-execution-authority.ts`).
   */
  if (tripScope) {
    await requireTripWritesEnabledTx(tx, actor.orgId);
  }
  await tx.$queryRaw`
    SELECT d.id
    FROM "Driver" d
    JOIN "Load" l ON l."driverId" = d.id AND l."orgId" = d."orgId"
    WHERE l.id = ${loadId} AND l."orgId" = ${actor.orgId}
    FOR UPDATE OF d
  `;
  await tx.$queryRaw`
    SELECT o.id
    FROM "Order" o
    JOIN "Load" l ON l."orderId" = o.id AND l."orgId" = o."orgId"
    WHERE l.id = ${loadId} AND l."orgId" = ${actor.orgId}
    FOR UPDATE OF o
  `;
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Load"
    WHERE id = ${loadId} AND "orgId" = ${actor.orgId}
    FOR UPDATE
  `;
  if (locked.length === 0) return { ok: false, reason: "not_found" };
  if (tripScope) {
    await takeAdvisoryXactLock(
      tx,
      `${actor.orgId}:trip:${tripScope.tripId}`
    );
  }

  const load = await tx.load.findFirst({
    where: { id: loadId, orgId: actor.orgId },
    select: PROMPT_SELECT,
  });
  if (!load) return { ok: false, reason: "not_found" };
  if (!isDriverCollectionMethod(load.paymentMethod)) return { ok: false, reason: "not_cod" };
  const stage = collectionStageForMethod(load.paymentMethod)!;
  if ((input.collectionStage ?? 'Delivery') !== stage) return { ok: false, reason: 'scope_conflict' };

  // A driver may only report on their own load. Office actors may record a
  // report on the driver's behalf (a phoned-in number still beats no record),
  // but the row always names the ASSIGNED driver, never the reporter.
  if (actor.role === "driver" && load.driverId !== actor.driverId) {
    return { ok: false, reason: "not_assigned" };
  }
  const driverId = load.driverId;
  if (!driverId) return { ok: false, reason: "not_assigned" };

  if (!tripScope) {
    if (load.tripLoads.length > 0) {
      return { ok: false, reason: "scope_conflict" };
    }
  } else {
    const movement = await tx.vehicleMovement.findFirst({
      where: {
        id: tripScope.movementId,
        orgId: actor.orgId,
        tripId: tripScope.tripId,
        loadId,
        removedAt: null,
      },
      select: {
        status: true,
        deliveryStopId: true,
        pickupStopId: true,
        trip: {
          select: {
            driverId: true,
            status: true,
            movements: {
              where: { removedAt: null },
              select: { id: true, loadId: true, status: true },
            },
          },
        },
        tripLoad: { select: { tripId: true, removedAt: true } },
        deliveryStop: { select: { status: true } },
        pickupStop: { select: { status: true } },
      },
    });
    if (
      !movement ||
      movement.tripLoad.removedAt ||
      movement.tripLoad.tripId !== tripScope.tripId ||
      movement.trip.driverId !== driverId ||
      movement.trip.status !== "InProgress" ||
      (stage === 'Pickup' ? movement.pickupStopId : movement.deliveryStopId) !== tripScope.stopId ||
      !["Arrived", "Working"].includes(stage === 'Pickup' ? movement.pickupStop.status : movement.deliveryStop.status) ||
      !isFinalLoadDeliveryMovement({
        movementId: tripScope.movementId,
        loadId,
        movements: movement.trip.movements,
        stage,
      })
    ) {
      return { ok: false, reason: "scope_conflict" };
    }
  }

  // The physical ceiling, from the shared settlement authority.
  const ceiling = ceilingFor(load);
  if (ceiling === null) return { ok: false, reason: 'amount_unknown' };
  if ((load.paymentMethod === 'COP' && input.expectedDueCents === undefined) ||
      (input.expectedDueCents !== undefined && input.expectedDueCents !== ceiling)) {
    return { ok: false, reason: 'due_changed', dueCents: ceiling };
  }
  if (input.amountCents > ceiling) {
    return { ok: false, reason: "exceeds_ceiling", ceilingCents: ceiling };
  }

  const mismatch = collectionOutcomeError(input.outcome, input.amountCents, ceiling);
  if (mismatch) return { ok: false, reason: 'outcome_mismatch', message: mismatch };
  if (input.amountCents > 0 && load.collectionInstrument && input.paymentInstrument !== load.collectionInstrument && (input.note?.trim().length ?? 0) < 3) {
    return { ok: false, reason: 'outcome_mismatch', message: 'Explain why the received instrument differs from the collection instructions.' };
  }
  if (input.collectionStage && input.amountCents > 0 && !input.paymentInstrument) return { ok: false, reason: "outcome_mismatch", message: "Record the payment instrument received." };
  const existing = load.codCollection as CollectionRow | null;
  if (existing && (existing.driverId !== driverId || (existing.collectionStage ?? "Delivery") !== stage || !sameTripScope(project(existing).tripScope, tripScope))) return { ok: false, reason: "scope_conflict" };
  const data = {
    driverId,
    amountCents: input.amountCents,
    outcome: input.outcome,
    note: input.note ?? null,
    collectedOn: dayToUtcDate(input.collectedOn),
    reportedByUserId: actor.userId,
    reportedAt: now,
    // An amendment re-opens the office's review: previously acknowledged
    // evidence no longer describes what the driver is now attesting to.
    acknowledgedAt: null,
    reviewedByUserId: null, reviewNote: null,
    collectionStage: stage, collectionDueCents: ceiling,
    paymentInstrument: input.paymentInstrument ?? null,
    paymentReference: input.paymentReference ?? null,
    collectedAt: input.collectedAt ? new Date(input.collectedAt) : null,
    requestId: input.requestId,
    tripId: tripScope?.tripId ?? null,
    stopId: tripScope?.stopId ?? null,
    movementId: tripScope?.movementId ?? null,
  };

  const saved = existing
    ? await tx.codCollection.update({
        where: { orgId_loadId: { orgId: actor.orgId, loadId } },
        data,
        select: COLLECTION_SELECT,
      })
    : await tx.codCollection.create({
        data: { orgId: actor.orgId, loadId, ...data },
        select: COLLECTION_SELECT,
      });

  const collection = project(saved as CollectionRow);
  // The ledger row, in the SAME transaction as the write it records. Outside it,
  // a crash between the two would leave a committed report with no idempotency
  // record — which is the pre-ledger behaviour this exists to end.
  await tx.mobileFinanceCommand.create({
    data: {
      orgId: actor.orgId,
      requestId: input.requestId,
      command: COD_LEDGER_COMMAND,
      loadId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      amountCents: input.amountCents,
      resultJson: JSON.stringify(collection),
    },
  });

  await logAction(
    actor,
    {
      action: existing ? "cod.report.amend" : "cod.report",
      entityType: "CodCollection",
      entityId: loadId,
      changes: {
        ...(existing
          ? { before: { amountCents: existing.amountCents, outcome: existing.outcome } }
          : {}),
        after: {
          amountCents: input.amountCents,
          outcome: input.outcome,
          driverId,
          ceilingCents: ceiling,
          tripScope,
        },
      },
      route: "POST /api/mobile/v1/finance/loads/[loadId]/cod-report",
      ip: metadata.ip,
      userAgent: metadata.userAgent,
    },
    tx
  );

  return { ok: true, replayed: false, collection };
}
