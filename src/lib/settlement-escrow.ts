import "server-only";
/**
 * Escrow as a settlement source (ACC-8): the per-statement contribution
 * (a plain "deduction" line, sourceType "escrow-contribution", capped by the
 * plan and by the distance to the target) and a pending release (the
 * "escrow-release" EARNING kind, capped by the balance). Called from
 * assembleConfiguredAndProposalLines inside the draft transaction; the
 * balance it reads is the finalized-lines fold (escrow/read.ts), never a
 * stored number.
 */
import type { Prisma } from "@prisma/client";
import { formatUSD } from "@/lib/money";
import { contributionCents, releaseCents } from "./escrow/derive";
import { escrowBalance, readEscrowAccount } from "./escrow/read";
import { ESCROW_CONTRIBUTION_SOURCE, ESCROW_RELEASE_SOURCE } from "./escrow/vocabulary";
import type { AssembledSettlementLine } from "./settlement-assembly";

export interface EscrowSourceSnapshot {
  version: 1;
  entry: "contribution" | "release";
  targetCents: number;
  perSettlementCents: number;
  balanceBeforeCents: number;
  /** release only: what was requested (the line may be capped by the balance). */
  requestedCents?: number;
  reason?: string;
}

export function parseEscrowSourceSnapshot(value: unknown): EscrowSourceSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.version !== 1 || (v.entry !== "contribution" && v.entry !== "release")) return null;
  if (![v.targetCents, v.perSettlementCents, v.balanceBeforeCents].every((n) => Number.isSafeInteger(n))) return null;
  return v as unknown as EscrowSourceSnapshot;
}

const blank = { loadId: null, planId: null, recurringDeductionId: null, codPolicy: null, policySource: null, overrideReason: null } as const;

export async function assembleEscrowLines(tx: Prisma.TransactionClient, orgId: string, driverId: string): Promise<AssembledSettlementLine[]> {
  const account = await readEscrowAccount(tx, orgId, driverId);
  if (!account) return [];
  const { balanceCents } = await escrowBalance(tx, orgId, driverId);
  const lines: AssembledSettlementLine[] = [];
  const contribution = contributionCents(account, balanceCents);
  if (contribution > 0) {
    const snapshot: EscrowSourceSnapshot = { version: 1, entry: "contribution", targetCents: account.targetCents, perSettlementCents: account.perSettlementCents, balanceBeforeCents: balanceCents };
    lines.push({ ...blank, kind: "deduction", label: `Escrow contribution · ${formatUSD(balanceCents + contribution)} of ${formatUSD(account.targetCents)}`, amountCents: contribution, sourceType: ESCROW_CONTRIBUTION_SOURCE, proposedAmountCents: contribution, sourceSnapshot: snapshot as unknown as Prisma.InputJsonValue });
  }
  const release = releaseCents(account.pendingReleaseCents, balanceCents);
  if (release > 0) {
    const snapshot: EscrowSourceSnapshot = { version: 1, entry: "release", targetCents: account.targetCents, perSettlementCents: account.perSettlementCents, balanceBeforeCents: balanceCents, requestedCents: account.pendingReleaseCents, reason: account.pendingReleaseReason ?? "" };
    lines.push({ ...blank, kind: "escrow-release", label: `Escrow release · ${account.pendingReleaseReason ?? "refund"}`, amountCents: release, sourceType: ESCROW_RELEASE_SOURCE, proposedAmountCents: release, sourceSnapshot: snapshot as unknown as Prisma.InputJsonValue });
  }
  return lines;
}
