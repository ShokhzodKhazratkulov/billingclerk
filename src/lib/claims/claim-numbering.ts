import "server-only";
import type { Prisma } from "@prisma/client";
import { allocateSequenceNumber, monthBucket } from "@/lib/sequence-numbering";

/**
 * CLM-YYYYMM-NNNN, per-org monthly ordinal (spec §4.1). A thin delegate over
 * the shared AppConfig counter (`src/lib/sequence-numbering.ts`) — the same
 * statement INV- numbers are minted with, keyed per org so two tenants
 * never share a sequence. Uniqueness among NON-VOID claims is the partial
 * unique `Claim_orgId_claimNumber_active_key` (migration
 * 20260830100000_claims_spine); a voided claim frees its number.
 *
 * Gaps are legal: createClaim bumps this BEFORE its insert, so a refused or
 * lost-race create burns a number (invoice.ts:186-189 precedent). Idempotent
 * replay is createClaim's job (Claim.createRequestId), not the counter's.
 */
export function claimSequenceKey(orgId: string, now: Date): string {
  return `claim_seq:${monthBucket(now)}:${orgId}`;
}

export function formatClaimNumber(bucket: string, sequence: number): string {
  return `CLM-${bucket}-${String(sequence).padStart(4, "0")}`;
}

export async function allocateClaimNumber(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date = new Date()
): Promise<string> {
  const sequence = await allocateSequenceNumber(tx, claimSequenceKey(orgId, now));
  return formatClaimNumber(monthBucket(now), sequence);
}
