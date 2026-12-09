import "server-only";
/**
 * Wave D finalize/void hooks for the settlements route (ACC-8 escrow,
 * ACC-9′ fuel chargeback). Kept beside route.ts so the route stays under
 * the LOC ceiling and each source's rule is readable in one place:
 *
 *   precheck (READ-ONLY, before any write): a stale draft — a release request
 *   that changed, a purchase voided/unflagged/already charged since the draft
 *   — REFUSES the finalize (409, re-draft). Never clamp, never skip a line.
 *   apply (after the pre-validated writes): consume the release request and
 *   stamp each purchase with its line, both count-checked; a shortfall
 *   throws so the whole finalize rolls back.
 *   reverse (void of a Finalized/Paid statement): free the purchases and
 *   put the release request back for the reissue.
 */
import type { Prisma } from "@prisma/client";
import { escrowBalance } from "@/lib/escrow/read";
import { consumePendingRelease, restorePendingRelease } from "@/lib/escrow/write";
import { ESCROW_CONTRIBUTION_SOURCE, ESCROW_RELEASE_SOURCE, FUEL_CHARGEBACK_SOURCE } from "@/lib/escrow/vocabulary";
import { captureError } from "@/lib/observe";
import { releaseChargebackLines, stampChargebackLines } from "@/lib/fuel/write";
import { parseEscrowSourceSnapshot } from "@/lib/settlement-escrow";
import { parseFuelChargebackSnapshot } from "@/lib/settlement-fuel-chargeback";

interface LineLike { id: string; kind: string; sourceType: string | null; amountCents: number; sourceSnapshot: unknown }
interface SettlementLike { id: string; driverId: string; lines: LineLike[] }

export type WaveDPrecheck =
  | { stale: "escrow-release" | "escrow-contribution" | "fuel-chargeback" }
  | { ok: { releaseCents: number; fuel: Array<{ fuelTransactionId: string; lineId: string }> } };

export async function precheckWaveDFinalize(tx: Prisma.TransactionClient, orgId: string, current: SettlementLike): Promise<WaveDPrecheck> {
  const releases = current.lines.filter((l) => l.sourceType === ESCROW_RELEASE_SOURCE);
  const contributions = current.lines.filter((l) => l.sourceType === ESCROW_CONTRIBUTION_SOURCE);
  const releaseCents = releases.reduce((s, l) => s + l.amountCents, 0);
  const contributionCents = contributions.reduce((s, l) => s + l.amountCents, 0);
  if (releases.length > 0 || contributions.length > 0) {
    // Re-derive the balance UNDER the finalize lock (Driver FOR UPDATE): the
    // draft's caps were computed against the balance at draft time, and a
    // statement voided in between moves it (adversarial review #1/#2).
    const [account, balance] = await Promise.all([
      tx.driverEscrowAccount.findFirst({ where: { orgId, driverId: current.driverId }, select: { pendingReleaseCents: true, targetCents: true } }),
      escrowBalance(tx, orgId, current.driverId),
    ]);
    if (releases.length > 0) {
      if (!account || account.pendingReleaseCents !== releaseCents) return { stale: "escrow-release" };
      if (releaseCents > balance.balanceCents) return { stale: "escrow-release" };
    }
    if (contributions.length > 0) {
      if (!account || balance.balanceCents + contributionCents > account.targetCents) return { stale: "escrow-contribution" };
    }
  }
  const fuel: Array<{ fuelTransactionId: string; lineId: string }> = [];
  for (const line of current.lines) {
    if (line.sourceType !== FUEL_CHARGEBACK_SOURCE) continue;
    const snap = parseFuelChargebackSnapshot(line.sourceSnapshot);
    if (!snap) return { stale: "fuel-chargeback" };
    const live = await tx.fuelTransaction.findFirst({ where: { orgId, id: snap.fuelTransactionId, chargeback: true, chargebackLineId: null, voidedAt: null, totalCents: line.amountCents }, select: { id: true } });
    if (!live) return { stale: "fuel-chargeback" };
    fuel.push({ fuelTransactionId: snap.fuelTransactionId, lineId: line.id });
  }
  return { ok: { releaseCents, fuel } };
}

export async function applyWaveDFinalize(tx: Prisma.TransactionClient, orgId: string, current: SettlementLike, checked: { releaseCents: number; fuel: Array<{ fuelTransactionId: string; lineId: string }> }): Promise<void> {
  if (checked.releaseCents > 0 && !(await consumePendingRelease(tx, orgId, current.driverId, checked.releaseCents))) {
    throw new Error("escrow release request changed under the finalize lock");
  }
  const stamped = await stampChargebackLines(tx, orgId, checked.fuel);
  if (stamped !== checked.fuel.length) throw new Error(`fuel chargeback stamp shortfall: ${stamped} of ${checked.fuel.length}`);
}

export async function reverseWaveDVoid(tx: Prisma.TransactionClient, orgId: string, current: SettlementLike): Promise<{ releasedFuelCount: number; restoredReleaseCents: number; releaseRestoreBlocked: boolean }> {
  const fuelLineIds = current.lines.filter((l) => l.sourceType === FUEL_CHARGEBACK_SOURCE).map((l) => l.id);
  const releasedFuelCount = await releaseChargebackLines(tx, orgId, fuelLineIds);
  const releases = current.lines.filter((l) => l.sourceType === ESCROW_RELEASE_SOURCE);
  let restoredReleaseCents = 0;
  let releaseRestoreBlocked = false;
  if (releases.length > 0) {
    // One request per statement (consume compared the SUM); restore the sum once.
    const total = releases.reduce((s, l) => s + l.amountCents, 0);
    const snap = parseEscrowSourceSnapshot(releases[0]!.sourceSnapshot);
    const restored = await restorePendingRelease(tx, orgId, current.driverId, total, snap?.reason || "Restored by void");
    if (restored) restoredReleaseCents = total;
    else {
      // A newer request already occupies the slot: say so in the audit row
      // rather than reporting a restore that did not happen (review #3).
      releaseRestoreBlocked = true;
      captureError(new Error("escrow release not restored on void: a newer request is queued"), { scope: "api.settlements.void.escrowRestore", extra: { settlementId: current.id, driverId: current.driverId, cents: total } });
    }
  }
  return { releasedFuelCount, restoredReleaseCents, releaseRestoreBlocked };
}
