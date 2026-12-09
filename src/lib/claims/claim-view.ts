import { formatUSD } from "@/lib/money";
import {
  CLAIM_STATUS_LABELS,
  CLAIM_TYPE_LABELS,
  isAddingDirection,
  isSubtractingDirection,
  type ClaimStatus,
  type ClaimType,
} from "./claim-kinds";

/**
 * Pure display + money math for claims (spec §4.1). ZERO-SERVER-IMPORT:
 * imports only the vocabulary leaf and money.ts (which imports nothing);
 * `claim-kinds.zero-import.test.ts` walks the graph.
 *
 * The C-5 contract lives here: `approvedAmountCents === null` means NOT
 * ADJUDICATED and is never coalesced to 0 — `adjudicationDisplay(null)`
 * returns a distinct kind the screens render as the words "Not adjudicated",
 * and `netClaimCostCents` never reads the approved amount at all (the ledger
 * is the carrier's own cost/recovery record; the adjudication is the
 * broker's/insurer's answer, and mixing the two would restate the claim).
 */
export class ClaimViewError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClaimViewError";
  }
}

export type ClaimStatusTone = "neutral" | "info" | "success" | "warning" | "error";

/** Total over CLAIM_STATUSES; an unknown status renders neutral, never throws. */
export function claimStatusTone(status: string): ClaimStatusTone {
  switch (status as ClaimStatus) {
    case "Open":
      return "info";
    case "Submitted":
      return "warning";
    case "Approved":
      return "success";
    case "Denied":
      return "error";
    case "Closed":
    case "Voided":
    default:
      return "neutral";
  }
}

export function claimStatusLabel(status: string): string {
  return (CLAIM_STATUS_LABELS as Record<string, string>)[status] ?? status;
}

export function claimTypeLabel(claimType: string): string {
  return (CLAIM_TYPE_LABELS as Record<string, string>)[claimType] ?? claimType;
}

export type AdjudicationDisplay =
  | { kind: "not-adjudicated" }
  | { kind: "amount"; cents: number; label: string };

/** null = not adjudicated (C-5). A present value must be integer cents ≥ 0. */
export function adjudicationDisplay(approvedAmountCents: number | null | undefined): AdjudicationDisplay {
  if (approvedAmountCents === null || approvedAmountCents === undefined) {
    return { kind: "not-adjudicated" };
  }
  assertMagnitude(approvedAmountCents, "approvedAmountCents");
  return { kind: "amount", cents: approvedAmountCents, label: formatUSD(approvedAmountCents) };
}

export const NOT_ADJUDICATED_LABEL = "Not adjudicated";

/** Render any nullable cents field: null → "—" (unknown), else formatted. */
export function optionalCentsLabel(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "—";
  assertMagnitude(cents, "cents");
  return formatUSD(cents);
}

function assertMagnitude(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new ClaimViewError(`${field} must be non-negative integer cents, got ${value}`);
  }
}

export interface CostLike {
  direction: string;
  amountCents: number;
  voidedAt: string | Date | null;
}

/** Signed contribution of ONE ledger row: +magnitude for an adding direction,
 *  −magnitude for a subtracting one. Throws on garbage — never `|| 0`. */
export function costSignedCents(cost: Pick<CostLike, "direction" | "amountCents">): number {
  assertMagnitude(cost.amountCents, "amountCents");
  if (isAddingDirection(cost.direction)) return cost.amountCents;
  if (isSubtractingDirection(cost.direction)) return -cost.amountCents;
  throw new ClaimViewError(`unknown cost direction ${JSON.stringify(cost.direction)}`);
}

/** Σ adds − Σ subtracts over NON-VOID rows, via the declared sign sets. */
export function netClaimCostCents(costs: readonly CostLike[]): number {
  let net = 0;
  for (const cost of costs) {
    if (cost.voidedAt !== null && cost.voidedAt !== undefined) continue;
    net += costSignedCents(cost);
  }
  if (!Number.isSafeInteger(net)) throw new ClaimViewError("net claim cost exceeds safe integer cents");
  return net;
}

export interface LoadSummaryInput {
  liveCount: number;
  adjudicatedCount: number;
  /** Prisma `_sum` returns null for an empty set. */
  claimedSum: number | null;
  approvedSum: number | null;
}

export interface ClaimLoadSummary {
  liveCount: number;
  adjudicatedCount: number;
  claimedCents: number;
  /** null = nothing adjudicated on this load (C-5) — never 0. */
  approvedCents: number | null;
}

/** The TS shaping half of claimLoadSummary (§5.7), kept pure so the C-5
 *  rule (an all-null approved set is null, never 0) is unit-testable. */
export function shapeClaimLoadSummary(input: LoadSummaryInput): ClaimLoadSummary {
  return {
    liveCount: input.liveCount,
    adjudicatedCount: input.adjudicatedCount,
    // A LIVE set with zero rows has claimed 0 — that IS the fact.
    claimedCents: input.claimedSum ?? 0,
    // Deliberately NOT `?? 0`: null means not adjudicated.
    approvedCents: input.adjudicatedCount > 0 ? input.approvedSum : null,
  };
}

export function claimHeadline(claim: {
  claimNumber: string;
  claimType: string;
  status: string;
  vin?: string | null;
  loadNumber?: string | null;
}): string {
  const subject = claim.vin ? `VIN ${claim.vin}` : claim.loadNumber ? `Load ${claim.loadNumber}` : null;
  return [claim.claimNumber, claimTypeLabel(claim.claimType), subject, claimStatusLabel(claim.status)]
    .filter(Boolean)
    .join(" · ");
}

export type { ClaimStatus, ClaimType };
