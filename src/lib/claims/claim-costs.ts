import "server-only";
import type { ClaimCost, Prisma } from "@prisma/client";
import { logAction } from "@/lib/audit";
import { MoneyError } from "@/lib/money";
import { CLAIM_COST_CATEGORIES, CLAIM_COST_DIRECTIONS, CLAIM_EDITABLE_STATUSES } from "./claim-kinds";
import { bumpClaimVersion, lockClaimRow, type ClaimActor } from "./claim";
import { refuse, type ClaimResult } from "./claim-refusal";

/**
 * THE single writer for `ClaimCost` (spec §4.4 rule 5, §5.5). Locks only the
 * Claim row (it cites no evidence, §5.0). The ledger FREEZES with the
 * adjudication (D-7): a post-approval cost is a new claim or a SAF-4b
 * concern, so both writers refuse `not-editable` once the claim leaves
 * Open/Submitted. A wrong entry is VOIDED with a reason, never edited or
 * deleted, so the ledger a packet was generated from can be reproduced.
 */
type Tx = Prisma.TransactionClient;

export interface AddClaimCostInput {
  category: string;
  direction: string;
  /** Magnitude, integer cents ≥ 0. 0 is legal (a "no charge" record). */
  amountCents: number;
  description: string;
  vendor?: string | null;
  incurredOn?: Date | null;
}

async function lockEditable(
  tx: Tx,
  orgId: string,
  claimId: string,
  expectedVersion: number
): Promise<ClaimResult<{ locked: true }>> {
  const row = await lockClaimRow(tx, orgId, claimId);
  if (!row) return refuse("not-found");
  if (row.version !== expectedVersion) return refuse("stale-version", { currentVersion: row.version });
  if (!CLAIM_EDITABLE_STATUSES.has(row.status)) return refuse("not-editable", { status: row.status });
  return { ok: true, locked: true };
}

/** §5.5 */
export async function addClaimCost(
  tx: Tx,
  orgId: string,
  claimId: string,
  expectedVersion: number,
  input: AddClaimCostInput,
  actor: ClaimActor
): Promise<ClaimResult<{ cost: ClaimCost; version: number }>> {
  // zod already checked these; the DB CHECK is the third opinion. A caller
  // that bypassed the schema still cannot insert a sign the ledger doesn't know.
  if (!(CLAIM_COST_DIRECTIONS as readonly string[]).includes(input.direction)) {
    throw new Error(`unknown cost direction ${JSON.stringify(input.direction)}`);
  }
  if (!(CLAIM_COST_CATEGORIES as readonly string[]).includes(input.category)) {
    throw new Error(`unknown cost category ${JSON.stringify(input.category)}`);
  }
  if (!Number.isInteger(input.amountCents) || input.amountCents < 0) {
    throw new MoneyError(`amountCents must be non-negative integer cents, got ${input.amountCents}`);
  }
  const lock = await lockEditable(tx, orgId, claimId, expectedVersion);
  if (!lock.ok) return lock;
  const cost = await tx.claimCost.create({
    data: {
      orgId,
      claimId,
      category: input.category,
      direction: input.direction,
      amountCents: input.amountCents,
      description: input.description,
      vendor: input.vendor ?? null,
      incurredOn: input.incurredOn ?? null,
      recordedByEmail: actor.session.email || null,
    },
  });
  const version = await bumpClaimVersion(tx, orgId, claimId, expectedVersion);
  await logAction(
    actor.session,
    {
      action: "claim.cost.add",
      entityType: "Claim",
      entityId: claimId,
      changes: { after: { costId: cost.id, direction: cost.direction, category: cost.category, amountCents: cost.amountCents } },
      route: actor.route,
      ip: actor.ip,
      userAgent: actor.userAgent,
    },
    tx
  );
  return { ok: true, cost, version };
}

/** §5.5 — single-use tombstone; count-0 is disambiguated by a follow-up read. */
export async function voidClaimCost(
  tx: Tx,
  orgId: string,
  claimId: string,
  expectedVersion: number,
  costId: string,
  reason: string,
  actor: ClaimActor,
  now: Date = new Date()
): Promise<ClaimResult<{ cost: ClaimCost; version: number }>> {
  const lock = await lockEditable(tx, orgId, claimId, expectedVersion);
  if (!lock.ok) return lock;
  const res = await tx.claimCost.updateMany({
    where: { id: costId, orgId, claimId, voidedAt: null }, // C-1: positive null form
    data: { voidedAt: now, voidReason: reason },
  });
  if (res.count === 0) {
    const exists = await tx.claimCost.findFirst({ where: { id: costId, orgId, claimId }, select: { id: true } });
    return exists ? refuse("cost-already-voided") : refuse("cost-not-found");
  }
  const cost = await tx.claimCost.findFirst({ where: { id: costId, orgId, claimId } });
  if (!cost) return refuse("cost-not-found");
  const version = await bumpClaimVersion(tx, orgId, claimId, expectedVersion);
  await logAction(
    actor.session,
    {
      action: "claim.cost.void",
      entityType: "Claim",
      entityId: claimId,
      changes: { before: { costId, amountCents: cost.amountCents, direction: cost.direction }, after: { voidReason: reason } },
      route: actor.route,
      ip: actor.ip,
      userAgent: actor.userAgent,
    },
    tx
  );
  return { ok: true, cost, version };
}
