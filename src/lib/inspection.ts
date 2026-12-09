/**
 * eBOL v1 (Phase 1b) — server-side inspection helpers (Db-typed, settlement.ts
 * style: thin routes call these inside withOrg; the state machine lives HERE,
 * server-enforced, never display-only).
 *
 * Defect-class guards baked in:
 *  - C-2/C-7: every transition (sign/void) is a SINGLE-USE updateMany whose
 *    where-clause carries the legal from-status — count 0 means the caller
 *    lost the race or the transition is illegal → the route answers 409.
 *  - C-1: the one {not:} filter is on status, which is NOT NULL (default
 *    "Draft"), so no NULL rows are silently dropped; the active-inspection
 *    uniqueness is a PARTIAL unique index (WHERE status <> 'Voided').
 *  - IDOR: storage keys are accepted only from server-side callers that just
 *    minted them (putDocument) — nothing here trusts a client pointer.
 *
 * InspectionToken is BOOTSTRAP-EXEMPT from RLS (resolved by token BEFORE the
 * org is known — Invitation precedent), so token reads/writes may run on bare
 * prisma; ALL LoadInspection/Photo/Damage access runs inside withOrg(orgId).
 */
import type { LoadInspection, Prisma } from "@prisma/client";
import type { InspectionExecutionScope } from "@/lib/inspection-execution-scope";
import {
  arrayToConditions,
  conditionsForbidCleanClaim,
  missingRequiredPhotoAngles,
  type PhotoAngle,
  type InspectionPhase,
} from "@/lib/inspection-shared";
export {
  INSPECTION_TOKEN_TTL_MS,
  resolveInspectionToken,
  rotateInspectionToken,
  type ResolvedInspectionToken,
} from "@/lib/inspection-token";

// Shared types and error predicates live in inspection-core.ts so this module
// and inspection-evidence-write.ts can both import them without a cycle.
import { lockInspectionOrder } from "@/lib/inspection-core";
import {
  reconcileConditionMarks,
  removeReconciledConditionMarks,
  type DeclaredRemovedMarks,
} from "@/lib/inspection-condition-reconcile";
import type { Db, InspectionMutationResult } from "@/lib/inspection-core";
export {
  PhaseSignedError,
  isPhaseSignedError,
  isForeignKeyConflict,
  lockInspectionOrder,
  type Db,
  type InspectionMutationResult,
} from "@/lib/inspection-core";

export class VehicleSelectionRequiredError extends Error {
  constructor(message = "Choose a Vehicle before starting an inspection on a multi-Vehicle Load.") {
    super(message);
    this.name = "VehicleSelectionRequiredError";
  }
}

/**
 * Find the load's ACTIVE (non-voided) inspection, creating it on first use.
 * Race-safe via the partial unique index (LoadInspection_active_load_key): a
 * concurrent first-mint that loses the create raises a unique violation which
 * PROPAGATES to the caller — we do NOT catch-and-re-query in-tx, because under
 * Postgres the surrounding transaction is aborted after the error and the
 * recovery query would throw "current transaction is aborted" (C-8/DB-semantics).
 * The POST mint route catches isUniqueViolation and retries the WHOLE withOrg
 * operation once against a fresh tx, which then finds the winner's row.
 * Caller runs this inside withOrg(orgId, tx).
 */
export async function getOrCreateActiveInspection(
  orgId: string,
  loadId: string,
  tx: Db,
  vehicleId?: string
): Promise<LoadInspection> {
  const load = await tx.load.findFirst({
    where: { id: loadId, orgId },
    select: {
      orderId: true,
      assignedVehicles: {
        where: { voidedAt: null },
        select: { id: true },
        orderBy: { position: "asc" },
      },
    },
  });
  if (!load) throw new VehicleSelectionRequiredError();
  if (load.orderId) {
    await tx.$queryRaw`
      SELECT id FROM "Order"
      WHERE id = ${load.orderId} AND "orgId" = ${orgId}
      FOR UPDATE
    `;
  }
  const capability = await tx.$queryRaw<Array<{ enabled: boolean }>>`
    SELECT obj_description(
      to_regprocedure('public.p6_vehicle_inspection_capability()'), 'pg_proc'
    ) = 'vehicle-inspection-v1' AS enabled
  `;
  if (!capability[0]?.enabled) {
    throw new VehicleSelectionRequiredError(
      "Vehicle inspections are paused briefly while the safe rollout finishes."
    );
  }
  const resolvedVehicleId = vehicleId ?? (
    load.assignedVehicles.length === 1 ? load.assignedVehicles[0].id : undefined
  );
  if (
    !resolvedVehicleId ||
    !load.assignedVehicles.some((vehicle) => vehicle.id === resolvedVehicleId)
  ) {
    throw new VehicleSelectionRequiredError();
  }
  const legacyInspection = await tx.loadInspection.findFirst({
    // prisma-not-ok: status is NOT NULL (default "Draft") — no NULL rows to drop.
    where: { orgId, loadId, vehicleId: null, status: { not: "Voided" } },
  });
  if (legacyInspection) {
    throw new VehicleSelectionRequiredError(
      "This Load has an active legacy Load-level inspection. Void or resolve it before starting Vehicle inspections."
    );
  }
  const existing = await tx.loadInspection.findFirst({
    // prisma-not-ok: status is NOT NULL (default "Draft") — no NULL rows to drop.
    where: { orgId, loadId, vehicleId: resolvedVehicleId, status: { not: "Voided" } },
  });
  if (existing) return existing;
  // Let a lost-race unique violation propagate — recovering in this aborted tx
  // is impossible; the mint route retries the whole tx (see the note above).
  return tx.loadInspection.create({
    data: { orgId, loadId, orderId: load.orderId, vehicleId: resolvedVehicleId },
  });
}

/** The parsed inspectionSaveSchema shape (structural — routes pass the zod
 *  output straight through). undefined = leave column untouched; null = clear. */
export interface InspectionSaveInput {
  odometer?: number | null;
  conditions?: readonly string[];
  comments?: string | null;
  exception?: string | null;
  partyName?: string | null;
  partyPhone?: string | null;
  keysCount?: number | null;
  remotesCount?: number | null;
  headrestsCount?: number | null;
}

/**
 * Partial field save for one phase — allowed ONLY while that phase is still
 * signable (pickup: Draft; delivery: Draft|PickupSigned). The guard is the
 * updateMany where-clause itself (single statement, race-safe), not a
 * read-then-write. Fields that don't belong to the phase are ignored.
 */
export async function applyInspectionSave(
  orgId: string,
  inspectionId: string,
  phase: InspectionPhase,
  input: InspectionSaveInput,
  tx: Db
): Promise<InspectionMutationResult> {
  const data: Prisma.LoadInspectionUpdateManyMutationInput = {};
  if (phase === "Pickup") {
    if (input.odometer !== undefined) data.pickupOdometer = input.odometer;
    if (input.conditions !== undefined) data.pickupConditions = arrayToConditions(input.conditions);
    if (input.comments !== undefined) data.pickupComments = input.comments;
    if (input.partyName !== undefined) data.consignorName = input.partyName;
    if (input.partyPhone !== undefined) data.consignorPhone = input.partyPhone;
  } else {
    if (input.odometer !== undefined) data.deliveryOdometer = input.odometer;
    if (input.conditions !== undefined) data.deliveryConditions = arrayToConditions(input.conditions);
    if (input.exception !== undefined) data.consigneeException = input.exception;
    if (input.partyName !== undefined) data.consigneeName = input.partyName;
    if (input.partyPhone !== undefined) data.consigneePhone = input.partyPhone;
    if (input.keysCount !== undefined) data.keysCount = input.keysCount;
    if (input.remotesCount !== undefined) data.remotesCount = input.remotesCount;
    if (input.headrestsCount !== undefined) data.headrestsCount = input.headrestsCount;
  }
  // Nothing applicable to this phase → no-op success (nothing was written).
  if (Object.keys(data).length === 0) return { ok: true };
  const res = await tx.loadInspection.updateMany({
    where: {
      id: inspectionId,
      orgId,
      // The phase-signed guard (C-2), as a status filter: same predicate as
      // canSignPhase, expressed in the WHERE so the check+write is atomic.
      status: phase === "Pickup" ? "Draft" : "PickupSigned",
    },
    data,
  });
  return res.count === 1 ? { ok: true } : { ok: false, reason: "conflict" };
}

// Attaching evidence — photos, condition marks, and the links between them —
// lives in inspection-evidence-write.ts (600-LOC ratchet). Re-exported so every
// route keeps its import path.
export {
  addInspectionPhoto,
  addInspectionDamage,
  type AddInspectionPhotoResult,
  type AddInspectionDamageResult,
} from "@/lib/inspection-evidence-write";

/**
 * A device clock is not evidence.
 *
 * Clamp the claimed instant to [createdAt, now]. An unparseable or out-of-range
 * claim becomes the SERVER instant rather than null: the tap happened — the
 * field's presence is the assertion — and only the instant is untrustworthy, so
 * discarding the whole attestation would refuse a driver whose clock is wrong.
 * The raw claim is preserved verbatim in the audit row.
 *
 * This is a new precedent on this row: every other timestamp here is
 * server-stamped. It is required because the attestation is made OFFLINE and
 * sent later — a driver who attests at 09:00 in a concrete garage and syncs at
 * 17:00 must not have "inspected at 17:00" on a legal document (defect class
 * C-31, a proxy read as proof). `pickupSignedAt` and `updatedAt` bound it from
 * the other side, so all three times stay on the record.
 *
 * THE LOWER BOUND IS PER PHASE, and the caller supplies it. For Pickup it is
 * `createdAt`. For Delivery it must be the later of `createdAt` and
 * `pickupSignedAt`: one LoadInspection row spans both phases and `createdAt` is
 * stamped at PICKUP, so bounding a delivery claim by it accepts an instant from
 * the middle of the haul — or from before the pickup signature — and prints it
 * verbatim on the bill of lading. An adjuster cross-checking that against ELD
 * or GPS impeaches the document, which is worse than having no instant at all.
 *
 * Absent claim → null. Nothing is invented for a client that said nothing.
 */
export function clampAttestation(
  claimed: string | null | undefined,
  earliest: Date | undefined,
  now: Date
): Date | null {
  if (claimed === null || claimed === undefined) return null;
  const parsed = new Date(claimed);
  if (Number.isNaN(parsed.getTime())) return now;
  if (parsed.getTime() > now.getTime()) return now;
  if (earliest && parsed.getTime() < earliest.getTime()) return now;
  return parsed;
}

/**
 * The earliest instant a DELIVERY condition claim can honestly carry.
 *
 * `createdAt` alone is the pickup-era bound (see `clampAttestation`). Named and
 * exported so the rule is testable on its own rather than inlined into a
 * `data:` literal where nothing can reach it.
 */
export function deliveryAttestationFloor(
  createdAt: Date | undefined,
  pickupSignedAt: Date | null | undefined
): Date | undefined {
  if (!createdAt) return pickupSignedAt ?? undefined;
  if (!pickupSignedAt) return createdAt;
  return pickupSignedAt.getTime() > createdAt.getTime() ? pickupSignedAt : createdAt;
}

/**
 * Does this client's condition claim count at all?
 *
 * Brief §B.6 Layer 3: the contract is scoped by a CLIENT CAPABILITY, never by a
 * date. A client that has not declared `conditionCapture: "v2"` has not agreed
 * to the contract, so its `conditionNoDamageAt` is ignored ENTIRELY — never
 * trust a value from a client that has not declared the shape it is speaking.
 *
 * This is not ceremony. The sign surface is token-authenticated and
 * session-less: without this check, anyone holding an inspection link can add
 * one multipart field with curl and write an affirmative "driver inspected this
 * vehicle and reported no damage" onto a signed legal document.
 */
export const CONDITION_CAPTURE_V2 = "v2";
export function attestationIsDeclared(conditionCapture: string | null | undefined): boolean {
  return conditionCapture === CONDITION_CAPTURE_V2;
}

/**
 * The audit row's record of what the client claimed and what the row kept.
 *
 * `claimed` present with `recorded: null` is the interesting pair, and it has
 * two very different causes: the clamp never produces null (an unparseable or
 * out-of-range instant becomes the SERVER instant), so a null recorded value
 * always means a coherence rule fired. `conditions` is what tells an
 * investigator WHICH one — a nulled attestation beside `conditions: "Snow"` is
 * self-explaining, and one with no conditions field is the marks rule.
 *
 * The field is OMITTED when nothing was ticked, so the ordinary attesting
 * sign's audit row stays byte-identical to what this route wrote before the
 * visibility rule existed. A key that appears on every row cannot be scanned
 * for; one that appears only on the rows it explains can.
 *
 * Pure and exported because the route it serves has no test file: a rule left
 * inline in `route.ts` is only reachable through a full multipart request.
 */
export function attestationAuditFragment(input: {
  claimed: string;
  recorded: Date | null | undefined;
  conditions: string | null | undefined;
}): { claimed: string; recorded: string | null; conditions?: string } {
  return {
    claimed: input.claimed,
    recorded: input.recorded ? input.recorded.toISOString() : null,
    ...(conditionsForbidCleanClaim(input.conditions)
      ? { conditions: String(input.conditions) }
      : {}),
  };
}

export interface SignPickupInput {
  consignorName: string;
  consignorSignatureKey: string;
  pickupDriverSignatureKey: string;
  lat?: number | null;
  lng?: number | null;
  /** When the FIX was taken — not when the signature was. See the migration. */
  locationAt?: Date | null;
  locationAccuracyM?: number | null;
  ip?: string | null;
  userAgent?: string | null;
  clientMutationId?: string | null;
  /**
   * The client's declaration that it speaks the condition contract ("v2"), or
   * absent. It does NOT gate the signature — the server records and prints, and
   * a client that omits it signs exactly as it does today. It gates whether the
   * `conditionNoDamageAt` beside it is BELIEVED at all (§B.6 Layer 3).
   */
  conditionCapture?: string | null;
  /** The driver's claimed no-damage instant, clamped before it is stored, and
   *  discarded outright unless `conditionCapture` declares the contract. */
  conditionNoDamageAt?: string | null;
  /**
   * The condition marks this device retired before the signature (F6).
   *
   * Applied INSIDE this transition so a queued `delete-damage` can no longer
   * lose a race with the seal and leave a removed mark on the signed document.
   * Absent — every client older than this build, and the web capture page —
   * reconciles nothing and behaves exactly as it did.
   */
  declaredRemovedMarks?: DeclaredRemovedMarks | null;
  /** Server-minted token authority, copied atomically onto signed evidence. */
  executionScope?: InspectionExecutionScope;
}

/** Pickup sign: Draft → PickupSigned, single-use (count 0 → 409). */
export async function signPickup(
  orgId: string,
  inspectionId: string,
  input: SignPickupInput,
  tx: Db
): Promise<InspectionMutationResult> {
  await lockInspectionOrder(orgId, inspectionId, tx);
  if (input.clientMutationId) {
    const replay = await tx.loadInspection.findFirst({
      where: { id: inspectionId, orgId },
      select: { status: true, pickupClientMutationId: true },
    });
    if (
      replay?.pickupClientMutationId === input.clientMutationId &&
      (replay.status === "PickupSigned" || replay.status === "Completed")
    ) {
      return { ok: true, replayed: true };
    }
  }
  const missingAngles = await requiredEvidenceMissing(orgId, inspectionId, "Pickup", tx);
  if (missingAngles.length > 0) {
    return { ok: false, reason: "insufficient_evidence", missingAngles };
  }
  // One read, two jobs: the clamp's lower bound and the coherence rule.
  // UNCONDITIONAL — the replay findFirst above runs only when clientMutationId
  // is present, and the web capture surface sends none.
  const row = await tx.loadInspection.findFirst({
    where: { id: inspectionId, orgId },
    // `pickupConditions` rides the SAME read as `createdAt` — no extra query for
    // the coherence rule, and it is the phase's own column, never the other's.
    select: { createdAt: true, pickupConditions: true },
  });
  // The ids, not a count. The count this transition needs is the one the phase
  // will hold AFTER the declared removals, and only the ids can produce it.
  const liveMarks = await tx.inspectionDamage.findMany({
    where: { orgId, inspectionId, phase: "Pickup" },
    select: { id: true },
  });
  const { effectiveMarks: marks, removeIds } = reconcileConditionMarks({
    liveIds: liveMarks.map((mark) => mark.id),
    declared: input.declaredRemovedMarks ?? { declared: false },
  });
  const res = await tx.loadInspection.updateMany({
    where: { id: inspectionId, orgId, status: "Draft" },
    data: {
      status: "PickupSigned",
      // UNCONDITIONAL, and forced to null when the phase has marks. The
      // device's clear is not trusted to have arrived — a mark and a clean
      // claim cannot coexist on the row, and the mechanism is the order lock
      // both this transition and every damage write now take, not client
      // cooperation. Writing it here puts the attestation in the SAME statement
      // as the signature, so it inherits the signature's IP, user agent, GPS
      // and audit row rather than needing parallel instrumentation.
      //
      // Scoped to a DECLARED client (§B.6 Layer 3): an undeclared client's
      // instant is discarded, not stored. Otherwise one extra multipart field
      // from anyone holding the inspection link writes an attested row.
      //
      // The stored CONDITIONS null it for the same reason marks do. "It was
      // dark / raining / snowing / the car was filthy" is the driver saying
      // they could not see the whole vehicle, and a vehicle nobody could see
      // cannot be certified undamaged on the document that sentence is printed
      // beside. The chips ride `save-fields`, which the outbox drains STRICTLY
      // before `sign-inspection`: `nextEligibleCommand` selects every save
      // first, then returns NULL until every save command reaches `done`, and
      // only then looks for the signature (`sync-contract.ts`). Not the
      // priority table — swapping those two numbers leaves the mobile suite
      // green, which is measured, not assumed. So by the time this statement
      // runs the column already holds what the driver ticked. That ordering is
      // what the device relies on; this belt is what means it does not have to.
      pickupConditionNoDamageAt:
        marks === 0 &&
        !conditionsForbidCleanClaim(row?.pickupConditions) &&
        attestationIsDeclared(input.conditionCapture)
          ? clampAttestation(input.conditionNoDamageAt, row?.createdAt, new Date())
          : null,
      consignorName: input.consignorName,
      consignorSignatureKey: input.consignorSignatureKey,
      pickupDriverSignatureKey: input.pickupDriverSignatureKey,
      pickupLat: input.lat ?? null,
      pickupLocationAt: input.locationAt ?? null,
      pickupLocationAccuracyM: input.locationAccuracyM ?? null,
      pickupLng: input.lng ?? null,
      pickupSignedAt: new Date(),
      pickupSignedIp: input.ip ?? null,
      pickupSignedUserAgent: input.userAgent ?? null,
      pickupClientMutationId: input.clientMutationId ?? null,
      ...(input.executionScope
        ? {
            pickupExecutionScope:
              input.executionScope as Prisma.InputJsonObject,
          }
        : {}),
    },
  });
  // STRICTLY AFTER the transition, and only when it actually fired. A count of
  // 0 means this phase was already signed — by a replay, or by a concurrent
  // request that won the single-use updateMany — and deleting marks off a
  // document somebody has already signed is the exact violation the post-sign
  // seal exists to prevent. Same transaction either way, so a reconciled
  // removal can never be visible without the signature that authorised it.
  if (res.count !== 1) return { ok: false, reason: "conflict" };
  await removeReconciledConditionMarks(orgId, inspectionId, "Pickup", removeIds, tx);
  return removeIds.length > 0 ? { ok: true, removedMarkIds: removeIds } : { ok: true };
}

/** Delivery sign-off payload. */
export interface SignDeliveryInput {
  consigneeName: string;
  consigneeSignatureKey: string;
  lat?: number | null;
  lng?: number | null;
  /** When the FIX was taken — not when the signature was. See the migration. */
  locationAt?: Date | null;
  locationAccuracyM?: number | null;
  ip?: string | null;
  userAgent?: string | null;
  clientMutationId?: string | null;
  /** See SignPickupInput. Recorded, not enforced, in this PR — and believed
   *  only from a client that declared the contract. */
  conditionCapture?: string | null;
  conditionNoDamageAt?: string | null;
  /** See SignPickupInput. Scoped to the DELIVERY phase's own marks. */
  declaredRemovedMarks?: DeclaredRemovedMarks | null;
  /** Server-minted token authority, copied atomically onto signed evidence. */
  executionScope?: InspectionExecutionScope;
}

/** Delivery sign: PickupSigned → Completed, single-use. */
export async function signDelivery(
  orgId: string,
  inspectionId: string,
  input: SignDeliveryInput,
  tx: Db
): Promise<InspectionMutationResult> {
  await lockInspectionOrder(orgId, inspectionId, tx);
  if (input.clientMutationId) {
    const replay = await tx.loadInspection.findFirst({
      where: { id: inspectionId, orgId },
      select: { status: true, deliveryClientMutationId: true },
    });
    if (
      replay?.deliveryClientMutationId === input.clientMutationId &&
      replay.status === "Completed"
    ) {
      return { ok: true, replayed: true };
    }
  }
  const missingAngles = await requiredEvidenceMissing(orgId, inspectionId, "Delivery", tx);
  if (missingAngles.length > 0) {
    return { ok: false, reason: "insufficient_evidence", missingAngles };
  }
  // The pickup twin, phase-scoped, plus `pickupSignedAt` — which is the whole
  // point of reading it. `createdAt` is stamped at PICKUP, so using it as the
  // delivery floor would accept a "no damage at delivery" instant from the
  // middle of the haul and print it verbatim.
  const row = await tx.loadInspection.findFirst({
    where: { id: inspectionId, orgId },
    // `deliveryConditions`, NOT `pickupConditions`. One row spans both phases:
    // reading the pickup column here would let a snowy origin veto an honest
    // clean delivery, and a clear origin certify a delivery made in the dark.
    select: { createdAt: true, pickupSignedAt: true, deliveryConditions: true },
  });
  // The pickup twin. Phase-scoped, so a pickup mark can neither be counted here
  // nor reached by a delivery declaration.
  const liveMarks = await tx.inspectionDamage.findMany({
    where: { orgId, inspectionId, phase: "Delivery" },
    select: { id: true },
  });
  const { effectiveMarks: marks, removeIds } = reconcileConditionMarks({
    liveIds: liveMarks.map((mark) => mark.id),
    declared: input.declaredRemovedMarks ?? { declared: false },
  });
  const res = await tx.loadInspection.updateMany({
    where: { id: inspectionId, orgId, status: "PickupSigned" },
    data: {
      status: "Completed",
      // The pickup twin of the visibility rule, on the DELIVERY column and the
      // DELIVERY chips. See signPickup for why a stated limitation and a clean
      // claim cannot share a signed document.
      deliveryConditionNoDamageAt:
        marks === 0 &&
        !conditionsForbidCleanClaim(row?.deliveryConditions) &&
        attestationIsDeclared(input.conditionCapture)
          ? clampAttestation(
              input.conditionNoDamageAt,
              deliveryAttestationFloor(row?.createdAt, row?.pickupSignedAt),
              new Date()
            )
          : null,
      consigneeName: input.consigneeName,
      consigneeSignatureKey: input.consigneeSignatureKey,
      deliveryLat: input.lat ?? null,
      deliveryLocationAt: input.locationAt ?? null,
      deliveryLocationAccuracyM: input.locationAccuracyM ?? null,
      deliveryLng: input.lng ?? null,
      deliverySignedAt: new Date(),
      deliverySignedIp: input.ip ?? null,
      deliverySignedUserAgent: input.userAgent ?? null,
      deliveryClientMutationId: input.clientMutationId ?? null,
      ...(input.executionScope
        ? {
            deliveryExecutionScope:
              input.executionScope as Prisma.InputJsonObject,
          }
        : {}),
    },
  });
  // See signPickup: reconciliation rides the transition, never a failed one.
  if (res.count !== 1) return { ok: false, reason: "conflict" };
  await removeReconciledConditionMarks(orgId, inspectionId, "Delivery", removeIds, tx);
  return removeIds.length > 0 ? { ok: true, removedMarkIds: removeIds } : { ok: true };
}

async function requiredEvidenceMissing(
  orgId: string,
  inspectionId: string,
  phase: InspectionPhase,
  tx: Db
): Promise<PhotoAngle[]> {
  const photos = await tx.inspectionPhoto.findMany({
    where: { orgId, inspectionId, phase },
    select: { angle: true },
  });
  return missingRequiredPhotoAngles(photos.map((photo) => photo.angle));
}

/**
 * Void (org-side admin): any non-voided status → Voided, terminal. The partial
 * unique ignores Voided rows, so a fresh inspection is creatable after. Tokens
 * are not touched — resolveInspectionToken treats a Voided target as invalid.
 */
export async function voidInspection(
  orgId: string,
  inspectionId: string,
  voidReason: string,
  tx: Db
): Promise<InspectionMutationResult> {
  // Trip execution holds this same Order lock while it validates inspection
  // evidence and records custody. Without the lock, a concurrent void could
  // commit between that read and the movement CAS, leaving a newly recorded
  // pickup/delivery whose proof was already invalid at commit time. Taking the
  // shared lock makes the two outcomes linear: movement first then an audited
  // retrospective void, or void first then a clean custody refusal.
  await lockInspectionOrder(orgId, inspectionId, tx);
  const res = await tx.loadInspection.updateMany({
    // prisma-not-ok: status is NOT NULL (default "Draft") — no NULL rows to drop.
    where: { id: inspectionId, orgId, status: { not: "Voided" } },
    data: { status: "Voided", voidedAt: new Date(), voidReason },
  });
  return res.count === 1 ? { ok: true } : { ok: false, reason: "conflict" };
}
