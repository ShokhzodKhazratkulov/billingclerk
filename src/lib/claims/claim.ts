import "server-only";
import type { Claim, Prisma } from "@prisma/client";
import type { OrgSession } from "@/lib/require-auth";
import { logAction, moneyEditChanges } from "@/lib/audit";
import { logActionCritical } from "@/lib/audit-critical";
import { startOfDayUTC } from "@/lib/date-utils";
import { lockInspectionOrder } from "@/lib/inspection-core";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { findLiveClaimCitingInspection } from "./claim-evidence-guard";
import { allocateClaimNumber } from "./claim-numbering";
import {
  CLAIM_EDITABLE_STATUSES,
  CLAIM_TRANSITIONS,
  canTransitionClaim,
  type ClaimStatus,
} from "./claim-kinds";
import { refuse, type ClaimResult } from "./claim-refusal";

/**
 * THE single writer for `Claim` (spec §4.4 rule 5, §5.1/§5.2/§5.4). Every
 * function runs inside the caller's `withOrg` transaction, returns a typed
 * refusal (never throws one), and takes its locks in the §5.0 order:
 *
 *   Order (lockInspectionOrder — ONLY when an inspection is cited)
 *     → Claim (FOR UPDATE by orgId,id) → ClaimDamageLink / ClaimCost
 *
 * `createClaim` takes the Order lock BEFORE the counter bump and the insert;
 * `updateClaimFields` takes the Accident lock first only when attaching one;
 * `transitionClaim` cites no evidence and locks only the Claim row.
 * `claim-lock-order.test.ts` pins both facts.
 *
 * `bumpClaimVersion` is exported so the evidence and cost writers can move
 * the optimistic-lock counter WITHOUT calling `claim.update` themselves —
 * the delegate stays in this file (claim-single-writer.test.ts).
 */
type Tx = Prisma.TransactionClient;

export interface ClaimActor {
  session: OrgSession;
  route: string;
  ip?: string;
  userAgent?: string;
}

export interface CreateClaimInput {
  requestId: string;
  claimType: string;
  loadId?: string | null;
  inspectionId?: string | null;
  vehicleId?: string | null;
  customerId?: string | null;
  accidentId?: string | null;
  incidentDate?: Date | null;
  reportedDate?: Date | null;
  description?: string | null;
  claimedAmountCents: number;
  reserveAmountCents?: number | null;
  deductibleCents?: number | null;
  insurerName?: string | null;
  policyNumber?: string | null;
  insurerClaimNumber?: string | null;
  adjusterName?: string | null;
  adjusterPhone?: string | null;
  adjusterEmail?: string | null;
}

export type CreateClaimResult = ClaimResult<{ claim: Claim; replayed: boolean }>;

/** The savepoint name is a private constant — never caller input (audit.ts:194-198). */
const CREATE_SAVEPOINT = "claim_create";

function assertCents(value: number | null | undefined, field: string): void {
  if (value === null || value === undefined) return;
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${field} must be non-negative integer cents, got ${value}`);
  }
}

async function findByRequestId(tx: Tx, orgId: string, requestId: string): Promise<Claim | null> {
  return tx.claim.findFirst({ where: { orgId, createRequestId: requestId } });
}

/** Shared accident attach lock. It nests outside Order/Claim locks so an
 * archive's FOR UPDATE cannot interleave with a live claim attach (C-57). */
async function lockLiveAccidentForClaim(
  tx: Tx,
  orgId: string,
  accidentId: string
): Promise<{ id: string; occurredOn: Date; loadId: string | null } | null> {
  const rows = await tx.$queryRaw<
    Array<{ id: string; occurredOn: Date; loadId: string | null }>
  >`
    SELECT "id", "occurredOn", "loadId"
    FROM "Accident"
    WHERE "id" = ${accidentId}
      AND "orgId" = ${orgId}
      AND "archivedAt" IS NULL
    FOR SHARE`;
  return rows[0] ?? null;
}

/** §5.1 */
export async function createClaim(
  tx: Tx,
  orgId: string,
  input: CreateClaimInput,
  actor: ClaimActor,
  now: Date = new Date()
): Promise<CreateClaimResult> {
  assertCents(input.claimedAmountCents, "claimedAmountCents");
  assertCents(input.reserveAmountCents, "reserveAmountCents");
  assertCents(input.deductibleCents, "deductibleCents");

  // 1. Idempotency fast path — no write, no audit row.
  const replay = await findByRequestId(tx, orgId, input.requestId);
  if (replay) return { ok: true, claim: replay, replayed: true };

  const accidentId = input.accidentId ?? null;
  if (accidentId) {
    const accident = await lockLiveAccidentForClaim(tx, orgId, accidentId);
    if (!accident) return refuse("accident-not-found");
    const requestedLoadId = input.loadId ?? null;
    if (
      accident.loadId !== null &&
      requestedLoadId !== null &&
      accident.loadId !== requestedLoadId
    ) {
      return refuse("accident-load-mismatch", {
        accidentLoadId: accident.loadId,
        claimLoadId: requestedLoadId,
      });
    }
  }

  // 2. Resolve the subject chain from the DB, never from the client.
  let orderId: string | null = null;
  let driverId: string | null = null;
  let truckId: string | null = null;
  let trailerId: string | null = null;
  let customerId: string | null = null;
  let vehicleId: string | null = null;
  const loadId = input.loadId ?? null;
  const inspectionId = input.inspectionId ?? null;

  if (loadId) {
    const load = await tx.load.findFirst({
      where: { id: loadId, orgId },
      select: { id: true, orderId: true, driverId: true, truckId: true, trailerId: true, customerId: true },
    });
    if (!load) return refuse("load-not-found");
    orderId = load.orderId;
    driverId = load.driverId;
    truckId = load.truckId;
    trailerId = load.trailerId;
    customerId = load.customerId;
  }
  if (input.customerId) {
    const customer = await tx.customer.findFirst({ where: { id: input.customerId, orgId }, select: { id: true } });
    if (!customer) return refuse("customer-not-found");
    customerId = customer.id;
  }

  if (inspectionId) {
    // Claim_evidence_check: an inspection is always cited THROUGH its load.
    if (!loadId) return refuse("inspection-not-on-load");
    // §5.0: the Order lock FIRST — the same lock voidInspection and the sign
    // transitions take first thing, so a void racing this create serializes.
    await lockInspectionOrder(orgId, inspectionId, tx);
    const inspection = await tx.loadInspection.findFirst({
      where: { id: inspectionId, orgId },
      select: { id: true, loadId: true, vehicleId: true, status: true },
    });
    if (!inspection) return refuse("inspection-not-found");
    if (inspection.loadId !== loadId) return refuse("inspection-not-on-load");
    if (inspection.status === "Voided") return refuse("inspection-voided");
    // A same-request concurrent creator may have committed while this call
    // waited for the Order lock. Preserve createRequestId idempotency before
    // applying the wider one-live-claim-per-inspection guard.
    const lockedReplay = await findByRequestId(tx, orgId, input.requestId);
    if (lockedReplay) {
      return { ok: true, claim: lockedReplay, replayed: true };
    }
    // The Order lock above is the canonical serialization point for every
    // inspection claimant, including accident cargo seeding. Re-read only
    // after that lock so concurrent ordinary creates and seeds cannot both
    // conclude that the inspection is unclaimed.
    const citation = await findLiveClaimCitingInspection(tx, orgId, inspectionId);
    if (citation) {
      return refuse("inspection-cited-by-claim", {
        claimId: citation.id,
        claimNumber: citation.claimNumber,
      });
    }
    if (inspection.vehicleId) {
      // Copied FROM the inspection; a differing client value is a mismatch.
      if (input.vehicleId && input.vehicleId !== inspection.vehicleId) return refuse("vehicle-mismatch");
      vehicleId = inspection.vehicleId;
    }
  }
  if (!vehicleId && input.vehicleId) {
    // No inspection-carried vehicle: the client's must be a non-void Vehicle on THIS load.
    if (!loadId) return refuse("vehicle-mismatch");
    const vehicle = await tx.vehicle.findFirst({
      where: { id: input.vehicleId, orgId, assignedLoadId: loadId, voidedAt: null }, // C-1: positive null form
      select: { id: true },
    });
    if (!vehicle) return refuse("vehicle-mismatch");
    vehicleId = vehicle.id;
  }

  // 3. Number — one atomic counter bump; a burned number on a later loss is legal.
  const claimNumber = await allocateClaimNumber(tx, orgId, now);

  // 4. Insert under a SAVEPOINT (C-7, D-2026-0829-2): a lost createRequestId
  //    race raises a unique violation that would otherwise poison the caller's
  //    transaction (25P02 on every later statement).
  await tx.$executeRaw`SAVEPOINT claim_create`;
  let claim: Claim;
  try {
    claim = await tx.claim.create({
      data: {
        orgId,
        claimNumber,
        claimType: input.claimType,
        status: "Open",
        incidentDate: input.incidentDate ?? null,
        reportedDate: input.reportedDate ?? startOfDayUTC(now),
        description: input.description ?? null,
        orderId,
        loadId,
        vehicleId,
        inspectionId,
        driverId,
        truckId,
        trailerId,
        customerId,
        accidentId,
        claimedAmountCents: input.claimedAmountCents,
        approvedAmountCents: null,
        reserveAmountCents: input.reserveAmountCents ?? null,
        deductibleCents: input.deductibleCents ?? null,
        insurerName: input.insurerName ?? null,
        policyNumber: input.policyNumber ?? null,
        insurerClaimNumber: input.insurerClaimNumber ?? null,
        adjusterName: input.adjusterName ?? null,
        adjusterPhone: input.adjusterPhone ?? null,
        adjusterEmail: input.adjusterEmail ?? null,
        createRequestId: input.requestId,
        recordedByEmail: actor.session.email || null,
        version: 0,
      },
    });
    await tx.$executeRaw`RELEASE SAVEPOINT claim_create`;
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT claim_create`;
    await tx.$executeRaw`RELEASE SAVEPOINT claim_create`;
    // A concurrent replay of the same requestId won the race: under READ
    // COMMITTED this re-read sees its committed row. Any OTHER unique
    // collision (the active claimNumber key) means the counter row was
    // hand-edited — rethrow, never mask.
    const winner = await findByRequestId(tx, orgId, input.requestId);
    if (!winner) throw error;
    return { ok: true, claim: winner, replayed: true };
  }
  void CREATE_SAVEPOINT;

  // 5. Audit — fail-open is right here (no money moves at create).
  await logAction(
    actor.session,
    {
      action: "claim.create",
      entityType: "Claim",
      entityId: claim.id,
      changes: {
        after: {
          claimNumber,
          claimType: claim.claimType,
          loadId,
          vehicleId,
          inspectionId,
          accidentId,
          claimedAmountCents: claim.claimedAmountCents,
        },
      },
      route: actor.route,
      ip: actor.ip,
      userAgent: actor.userAgent,
    },
    tx
  );
  return { ok: true, claim, replayed: false };
}

interface LockedClaimRow {
  id: string;
  status: string;
  version: number;
  approvedAmountCents: number | null;
  claimedAmountCents: number;
  reserveAmountCents: number | null;
  deductibleCents: number | null;
  customerId: string | null;
  submittedAt: Date | null;
  loadId: string | null;
}

/** `SELECT … FOR UPDATE` on the Claim row (the lines/route.ts:36 idiom). */
export async function lockClaimRow(tx: Tx, orgId: string, id: string): Promise<LockedClaimRow | null> {
  const rows = await tx.$queryRaw<LockedClaimRow[]>`
    SELECT "id", "status", "version", "approvedAmountCents", "claimedAmountCents",
           "reserveAmountCents", "deductibleCents", "customerId", "submittedAt", "loadId"
    FROM "Claim"
    WHERE "id" = ${id} AND "orgId" = ${orgId}
    FOR UPDATE`;
  return rows[0] ?? null;
}

/** Bump the optimistic-lock counter for a claim the caller already holds
 *  FOR UPDATE and has version-checked. Returns the new version. */
export async function bumpClaimVersion(
  tx: Tx,
  orgId: string,
  id: string,
  expectedVersion: number
): Promise<number> {
  const next = expectedVersion + 1;
  await tx.claim.update({ where: { id, orgId }, data: { version: next } });
  return next;
}

export interface ClaimFieldPatch {
  description?: string | null;
  incidentDate?: Date | null;
  /** NOT NULL on the row (D-10) — absent means "leave unchanged", never null. */
  reportedDate?: Date;
  claimedAmountCents?: number;
  reserveAmountCents?: number | null;
  deductibleCents?: number | null;
  customerId?: string | null;
  accidentId?: string | null;
  insurerName?: string | null;
  policyNumber?: string | null;
  insurerClaimNumber?: string | null;
  adjusterName?: string | null;
  adjusterPhone?: string | null;
  adjusterEmail?: string | null;
}

/** §5.2 */
export async function updateClaimFields(
  tx: Tx,
  orgId: string,
  id: string,
  expectedVersion: number,
  patch: ClaimFieldPatch,
  actor: ClaimActor
): Promise<ClaimResult<{ claim: Claim }>> {
  assertCents(patch.claimedAmountCents, "claimedAmountCents");
  assertCents(patch.reserveAmountCents, "reserveAmountCents");
  assertCents(patch.deductibleCents, "deductibleCents");
  let discoveredClaimLoadId: string | null | undefined;
  let accidentLoadId: string | null | undefined;
  if (patch.accidentId) {
    // Claim must not be locked before Accident (global order). Discover its
    // immutable load without a row lock, lock Accident, then lock Claim below
    // and revalidate against the authoritative locked row.
    const discovered = await tx.claim.findFirst({
      where: { id, orgId },
      select: { id: true, loadId: true },
    });
    if (!discovered) return refuse("not-found");
    discoveredClaimLoadId = discovered.loadId;
    const accident = await lockLiveAccidentForClaim(
      tx,
      orgId,
      patch.accidentId
    );
    if (!accident) return refuse("accident-not-found");
    accidentLoadId = accident.loadId;
  }
  const row = await lockClaimRow(tx, orgId, id);
  if (!row) return refuse("not-found");
  if (
    discoveredClaimLoadId !== undefined &&
    row.loadId !== discoveredClaimLoadId
  ) {
    // No supported writer changes Claim.loadId. If an out-of-band writer did,
    // use the locked row below; never trust the pre-lock discovery.
    discoveredClaimLoadId = row.loadId;
  }
  if (row.version !== expectedVersion) return refuse("stale-version", { currentVersion: row.version });
  if (!CLAIM_EDITABLE_STATUSES.has(row.status)) return refuse("not-editable", { status: row.status });
  if (
    accidentLoadId !== undefined &&
    accidentLoadId !== null &&
    row.loadId !== null &&
    accidentLoadId !== row.loadId
  ) {
    return refuse("accident-load-mismatch", {
      accidentLoadId,
      claimLoadId: row.loadId,
    });
  }
  const { customerId, accidentId, ...scalars } = patch;
  if (customerId) {
    const customer = await tx.customer.findFirst({ where: { id: customerId, orgId }, select: { id: true } });
    if (!customer) return refuse("customer-not-found");
  }
  const claim = await tx.claim.update({
    where: { id, orgId },
    data: {
      ...scalars,
      version: expectedVersion + 1,
      // Re-resolved in-org above; the relation form keeps Prisma's checked
      // input (orgId is shared by nine relations, so the scalar form is refused).
      ...(customerId === undefined
        ? {}
        : customerId === null
          ? { customer: { disconnect: true } }
          : { customer: { connect: { orgId_id: { orgId, id: customerId } } } }),
      ...(accidentId === undefined
        ? {}
        : accidentId === null
          ? { accident: { disconnect: true } }
          : {
              accident: {
                connect: { orgId_id: { orgId, id: accidentId } },
              },
            }),
    },
  });
  const money = moneyEditChanges(
    {
      claimedAmountCents: row.claimedAmountCents,
      reserveAmountCents: row.reserveAmountCents,
      deductibleCents: row.deductibleCents,
    },
    {
      claimedAmountCents: claim.claimedAmountCents,
      reserveAmountCents: claim.reserveAmountCents,
      deductibleCents: claim.deductibleCents,
    }
  );
  await logAction(
    actor.session,
    {
      action: "claim.update",
      entityType: "Claim",
      entityId: id,
      changes: money ?? { after: { fields: Object.keys(patch) } },
      route: actor.route,
      ip: actor.ip,
      userAgent: actor.userAgent,
    },
    tx
  );
  return { ok: true, claim };
}

export interface TransitionPayload {
  approvedAmountCents?: number | null;
  reason?: string | null;
}

/** §5.4 — the transition table is consulted HERE and nowhere else (C-2). */
export async function transitionClaim(
  tx: Tx,
  orgId: string,
  id: string,
  expectedVersion: number,
  to: ClaimStatus,
  payload: TransitionPayload,
  actor: ClaimActor,
  now: Date = new Date()
): Promise<ClaimResult<{ claim: Claim }>> {
  assertCents(payload.approvedAmountCents, "approvedAmountCents");
  const row = await lockClaimRow(tx, orgId, id);
  if (!row) return refuse("not-found");
  if (row.version !== expectedVersion) return refuse("stale-version", { currentVersion: row.version });
  if (!canTransitionClaim(row.status, to)) {
    return refuse("illegal-transition", {
      from: row.status,
      to,
      allowed: (CLAIM_TRANSITIONS as Record<string, readonly string[] | undefined>)[row.status] ?? [],
    });
  }

  const data: Prisma.ClaimUpdateInput = { status: to, version: expectedVersion + 1 };
  let approvedAfter: number | null = row.approvedAmountCents;
  switch (to) {
    case "Approved": {
      const cents = payload.approvedAmountCents;
      if (cents === null || cents === undefined) return refuse("approved-amount-required");
      data.approvedAmountCents = cents;
      data.adjudicatedAt = now;
      approvedAfter = cents;
      break;
    }
    case "Denied":
      // An adjudication at zero — Claim_adjudication_check's second arm.
      data.approvedAmountCents = 0;
      data.adjudicatedAt = now;
      approvedAfter = 0;
      break;
    case "Submitted":
      if (!row.submittedAt) data.submittedAt = now;
      break;
    case "Open":
      // A recall from Submitted: approvedAmountCents is already null.
      break;
    case "Closed":
      // 4a's close has NO conservation invariant — B-6 is SAF-4b's and
      // depends on DeductionPlan.appliedCents, which 4a never creates.
      data.closedAt = now;
      break;
    case "Voided": {
      const reason = payload.reason?.trim();
      if (!reason) return refuse("reason-required");
      data.voidedAt = now;
      data.voidReason = reason;
      break;
    }
  }
  const claim = await tx.claim.update({ where: { id, orgId }, data });

  const audit = {
    action: `claim.${to.toLowerCase()}`,
    entityType: "Claim",
    entityId: id,
    changes: {
      before: { status: row.status, approvedAmountCents: row.approvedAmountCents },
      after: { status: to, approvedAmountCents: approvedAfter },
    },
    route: actor.route,
    ip: actor.ip,
    userAgent: actor.userAgent,
  };
  // Money adjudications and voids are fail-CLOSED: no audit row, no commit.
  if (to === "Approved" || to === "Denied" || to === "Voided") {
    await logActionCritical(actor.session, audit, tx);
  } else {
    await logAction(actor.session, audit, tx);
  }
  return { ok: true, claim };
}
