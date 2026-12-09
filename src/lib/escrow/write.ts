import "server-only";
/**
 * THE single writer for DriverEscrowAccount (ACC-8; enforced by
 * NO_DIRECT_ESCROW_WRITE in eslint.config.mjs and escrow-single-writer.
 * test.ts). Takes the caller's tx + orgId. The balance is never written —
 * only the plan and the pending release request. Finalize CONSUMES a pending
 * release (consumePendingRelease, count-checked so a stale draft cannot pay
 * a request that changed since it was assembled); void RESTORES it.
 */
import type { DriverEscrowAccount, Prisma } from "@prisma/client";
import type { EscrowReleaseInput, EscrowStatusInput, EscrowUpsertInput } from "./validation";

export const ESCROW_REFUSAL_STATUS = { "driver-not-found": 404, "no-account": 404, "exceeds-balance": 422, "release-pending": 409, "closed": 409 } as const;
export type EscrowRefusalCode = keyof typeof ESCROW_REFUSAL_STATUS;
export interface EscrowRefusal { code: EscrowRefusalCode; status: number; detail?: Record<string, unknown> }
type Refused = { ok: false; refusal: EscrowRefusal };
const refuse = (code: EscrowRefusalCode, detail?: Record<string, unknown>): Refused => ({ ok: false, refusal: { code, status: ESCROW_REFUSAL_STATUS[code], ...(detail ? { detail } : {}) } });
export type EscrowResult = { ok: true; account: DriverEscrowAccount; before?: Partial<DriverEscrowAccount> } | Refused;

export async function upsertEscrowAccount(tx: Prisma.TransactionClient, orgId: string, driverId: string, actor: { email: string }, input: EscrowUpsertInput): Promise<EscrowResult> {
  if (!(await tx.driver.findFirst({ where: { id: driverId, orgId }, select: { id: true } }))) return refuse("driver-not-found");
  const current = await tx.driverEscrowAccount.findFirst({ where: { orgId, driverId } });
  if (current) {
    const account = await tx.driverEscrowAccount.update({ where: { id: current.id }, data: { targetCents: input.targetCents, perSettlementCents: input.perSettlementCents, notes: input.notes } });
    return { ok: true, account, before: { targetCents: current.targetCents, perSettlementCents: current.perSettlementCents, notes: current.notes } };
  }
  const account = await tx.driverEscrowAccount.create({ data: { orgId, driverId, targetCents: input.targetCents, perSettlementCents: input.perSettlementCents, notes: input.notes, createdByEmail: actor.email } });
  return { ok: true, account };
}

/** Queue a refund; the NEXT draft pays it as an escrow-release line. One at a time. */
export async function requestRelease(tx: Prisma.TransactionClient, orgId: string, driverId: string, input: EscrowReleaseInput, balanceCents: number): Promise<EscrowResult> {
  const current = await tx.driverEscrowAccount.findFirst({ where: { orgId, driverId } });
  if (!current) return refuse("no-account");
  if (input.amountCents > balanceCents) return refuse("exceeds-balance", { balanceCents });
  // Conditional on "no request queued" — the row itself is the arbiter, not a
  // read-then-write (adversarial review 2026-09-07 #6); a concurrent request
  // loses with a 409 instead of silently overwriting the first.
  const claimed = await tx.driverEscrowAccount.updateMany({
    where: { id: current.id, orgId, pendingReleaseCents: 0 },
    data: { pendingReleaseCents: input.amountCents, pendingReleaseReason: input.reason },
  });
  if (claimed.count !== 1) return refuse("release-pending", { pendingReleaseCents: current.pendingReleaseCents });
  const account = await tx.driverEscrowAccount.findFirstOrThrow({ where: { id: current.id, orgId } });
  return { ok: true, account, before: { pendingReleaseCents: 0 } };
}

export async function cancelRelease(tx: Prisma.TransactionClient, orgId: string, driverId: string): Promise<EscrowResult> {
  const current = await tx.driverEscrowAccount.findFirst({ where: { orgId, driverId } });
  if (!current) return refuse("no-account");
  const account = await tx.driverEscrowAccount.update({ where: { id: current.id }, data: { pendingReleaseCents: 0, pendingReleaseReason: null } });
  return { ok: true, account, before: { pendingReleaseCents: current.pendingReleaseCents, pendingReleaseReason: current.pendingReleaseReason } };
}

export async function setEscrowStatus(tx: Prisma.TransactionClient, orgId: string, driverId: string, input: EscrowStatusInput): Promise<EscrowResult> {
  const current = await tx.driverEscrowAccount.findFirst({ where: { orgId, driverId } });
  if (!current) return refuse("no-account");
  const account = await tx.driverEscrowAccount.update({ where: { id: current.id }, data: { status: input.status } });
  return { ok: true, account, before: { status: current.status } };
}

/**
 * Finalize: the release line about to become money must still match the
 * request. Returns false when the request changed or vanished since the
 * draft was assembled — the caller refuses the finalize (re-draft), never
 * pays a stale amount.
 */
export async function consumePendingRelease(tx: Prisma.TransactionClient, orgId: string, driverId: string, releasedCents: number): Promise<boolean> {
  const result = await tx.driverEscrowAccount.updateMany({
    where: { orgId, driverId, pendingReleaseCents: releasedCents },
    data: { pendingReleaseCents: 0, pendingReleaseReason: null },
  });
  return result.count === 1;
}

/**
 * Void: the request was not paid after all; put it back for the reissue.
 * Returns whether it could — a NEW request queued after the finalize occupies
 * the slot, and the caller reports that rather than pretending (review #3).
 */
export async function restorePendingRelease(tx: Prisma.TransactionClient, orgId: string, driverId: string, cents: number, reason: string): Promise<boolean> {
  const r = await tx.driverEscrowAccount.updateMany({ where: { orgId, driverId, pendingReleaseCents: 0 }, data: { pendingReleaseCents: cents, pendingReleaseReason: reason } });
  return r.count === 1;
}
