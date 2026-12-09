/**
 * Pure escrow arithmetic (ACC-8). ZERO-SERVER-IMPORT. Every input and output
 * is integer cents; garbage throws (C-5) rather than becoming a $0 line.
 */
import { MoneyError, type Cents } from "@/lib/money";
import type { EscrowStatus } from "./vocabulary";

function assertCents(v: number, what: string): void {
  if (!Number.isSafeInteger(v) || v < 0) throw new MoneyError(`escrow: ${what} must be non-negative integer cents, got ${v}`);
}

/**
 * What THIS statement withholds: the per-statement cap, never more than the
 * distance left to the target, nothing once the target is reached or the
 * plan is not Active.
 */
export function contributionCents(plan: { status: EscrowStatus | string; targetCents: Cents; perSettlementCents: Cents }, balanceCents: Cents): Cents {
  assertCents(plan.targetCents, "targetCents");
  assertCents(plan.perSettlementCents, "perSettlementCents");
  assertCents(balanceCents, "balanceCents");
  if (plan.status !== "Active") return 0;
  const remaining = plan.targetCents - balanceCents;
  if (remaining <= 0) return 0;
  return Math.min(plan.perSettlementCents, remaining);
}

/** What THIS statement pays back: the request, never more than the balance. */
export function releaseCents(pendingReleaseCents: Cents, balanceCents: Cents): Cents {
  assertCents(pendingReleaseCents, "pendingReleaseCents");
  assertCents(balanceCents, "balanceCents");
  return Math.max(0, Math.min(pendingReleaseCents, balanceCents));
}

/** Balance from a ledger of finalized/paid lines: contributions − releases. */
export function balanceFromLines(lines: ReadonlyArray<{ sourceType: string | null; amountCents: Cents; waived: boolean }>): { balanceCents: Cents; contributedCents: Cents; releasedCents: Cents } {
  let contributedCents = 0;
  let releasedCents = 0;
  for (const l of lines) {
    assertCents(l.amountCents, "line amount");
    if (l.sourceType === "escrow-contribution" && !l.waived) contributedCents += l.amountCents;
    else if (l.sourceType === "escrow-release") releasedCents += l.amountCents;
  }
  const balanceCents = contributedCents - releasedCents;
  if (balanceCents < 0) throw new MoneyError(`escrow: released ${releasedCents} exceeds contributed ${contributedCents}`);
  return { balanceCents, contributedCents, releasedCents };
}
