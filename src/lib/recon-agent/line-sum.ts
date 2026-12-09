/**
 * Reconciliation agent (REC-1) — LINE-SUM vs STATED-TOTAL cross-foot. A PURE module
 * (no db/fetch/LLM). Guard 2 of PR-3's value-level amount guards.
 *
 * Some remittance documents STATE a total on the document (the ACV voucher's header
 * "Amount    $440.00" line; an HTML voucher's "Total" cell; a Syngin advice's page total).
 * When an adapter can read that stated total, it stamps it on EVERY draft it emits from that
 * blob as `rawExtract.statedTotalCents` (integer cents). This module cross-foots: if the
 * per-line amounts a blob produced do NOT sum to the stated total, the extractor mis-mapped
 * a column somewhere in that blob (the ACV header-ref bug's cousin — a whole-table mis-read,
 * e.g. reading "Amount Due" instead of "Payment Amt", or dropping/duplicating a line). We
 * cannot tell WHICH line is wrong, so EVERY row from that blob is UNVERIFIED.
 *
 * MONEY (C-5): amounts are integer cents, summed as integers only — no float, no `|| 0`
 * (a null line amount is EXCLUDED from the sum, never coerced to 0; see the note below).
 *
 * The "stated total" lives in rawExtract, not on the EvidenceDraft top-level, per the PR-3
 * contract decision: it is per-blob AUDIT metadata (like the ACV headerReference), not a
 * match signal, and putting it on rawExtract needs no schema/type change to EvidenceDraft.
 * The KEY that groups drafts into a blob is provided by the caller (intake groups the drafts
 * of one paste); here we operate on ONE blob's drafts at a time.
 */

/** Read an integer-cents `statedTotalCents` off a draft's rawExtract, or null when the blob
 *  stated no total (or the value is not a positive integer — defensive; never trust a float
 *  or a garbage cell as a total). */
export function readStatedTotalCents(rawExtract: Record<string, unknown>): number | null {
  const v = (rawExtract as { statedTotalCents?: unknown }).statedTotalCents;
  if (typeof v === "number" && Number.isInteger(v) && v > 0) return v;
  return null;
}

/** One blob's line for the cross-foot: its amount (integer cents, or null when the line
 *  named no amount) and the stated total it carries (same on every line of the blob, or
 *  null when the blob stated no total). */
export interface LineForSum {
  amountCents: number | null;
  statedTotalCents: number | null;
}

/**
 * Cross-foot ONE blob's lines against their stated total. Returns whether the lines should
 * be marked UNVERIFIED:
 *   - NO stated total on the blob (statedTotalCents null on all lines) → no-op → false
 *     (nothing to cross-foot against; guard 1 still grounds each amount independently).
 *   - a stated total is present → sum the line amountCents (integers only; a NULL line
 *     amount is EXCLUDED from the sum — it named no amount, so it can't contribute; but its
 *     presence still means we compare the sum of the PRESENT amounts to the total) and
 *     compare to the total. Sum !== total → true (mismatch → mark ALL rows unverified).
 *
 * The stated total is read from the FIRST line that carries one (they are all identical by
 * construction — the adapter stamps the same value on every draft). If lines disagree on the
 * stated total (shouldn't happen), we conservatively use the max seen and still compare — a
 * disagreement itself will surface as a mismatch.
 */
export function lineSumMismatch(lines: LineForSum[]): boolean {
  if (lines.length === 0) return false;
  // The blob's stated total (identical across lines by construction). Null → no cross-foot.
  let total: number | null = null;
  for (const l of lines) {
    if (l.statedTotalCents != null) {
      total = total == null ? l.statedTotalCents : Math.max(total, l.statedTotalCents);
    }
  }
  if (total == null) return false; // no stated total → nothing to cross-foot → no-op

  // Sum the PRESENT line amounts as integers (null excluded — never coerced to 0, C-5).
  let sum = 0;
  for (const l of lines) {
    if (l.amountCents != null) sum += l.amountCents;
  }
  return sum !== total;
}
