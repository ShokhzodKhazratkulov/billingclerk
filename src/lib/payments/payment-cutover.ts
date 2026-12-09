/** Shared ACC-1 deployment-gate identity (zero server imports). */
export const ACC1_CANONICAL_WRITES_KEY = "acc1:payment-ledger:canonical-writes";

/**
 * Preserve a legacy chronology when catch-up must replace a receipt after an
 * old deployment cleared Financials.paidDate during a downward correction.
 * Callers pass active receipts in deterministic chronological order.
 */
export function selectLegacyCatchupReceivedDate(
  paidDate: Date | null,
  activeReceipts: ReadonlyArray<{ receivedDate: Date }>,
): Date | null {
  return paidDate ?? activeReceipts[activeReceipts.length - 1]?.receivedDate ?? null;
}
