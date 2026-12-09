/**
 * REC-1 adapter — Syngin VENDPYMT remittance (roadmap §3, L1). Syngin pays a BATCH of loads
 * with one ACH and emails a "Payment Notification" carrying a VENDPYMT<n>.pdf advice.
 *
 * TWO SHAPES, both handled:
 *
 * (A) The REAL advice (audit 2026-08-03, fixture syngin-vendpymt-remittance-real-multirow.txt).
 *     ONE "VENDPYMT<n>" token appears in the header block; the money lives in a "Transaction
 *     Detail" TABLE whose rows carry NO VENDPYMT token at all:
 *
 *       Payment Amount $6,600.00 … VENDPYMT190392 … PAYMENT DATE 07/31/2026
 *       Transaction Detail DATE REFERENCE DESCRIPTION ORIGINAL AMOUNT AMOUNT DUE DISCOUNT PAYMENT AMOUNT
 *       07/28/2026 10397324 1FDUF4GY7BEA 38135 $1,200.00 $1,200.00 $1,200.00
 *       07/28/2026 10396551 1FT7W2B63ME D57255  $600.00   $600.00   $600.00
 *       …
 *       TOTAL $6,600.00
 *
 *     Each row = one settled load: its own reference and its OWN amount. The row's payment
 *     amount is the LAST money token on the row (ORIGINAL / DUE / DISCOUNT / PAYMENT columns,
 *     with DISCOUNT frequently blank — so the column COUNT is never assumed, only "last").
 *
 * (B) The legacy per-row shape this adapter was originally written against, where every row
 *     leads with its own VENDPYMT token:
 *       VENDPYMT0098231  Order 10233145  $450.00  08/19/2026
 *
 * WHY (A) MATTERS — the defect this fix closes (audit 2026-08-03): the old parser required a
 * VENDPYMT token ON the row. A real advice therefore produced exactly ONE draft, pairing the
 * FIRST row's reference with the header's "Payment Amount" — the BATCH TOTAL. On the measured
 * fixture that was ref 10397324 (a $1,200 load) with amountCents 660000. Booking that would
 * have marked a $1,200 invoice paid $6,600 and silently swallowed the other ten loads. The
 * table path now emits one draft per row with that row's own amount.
 *
 * PDF-TEXT REALITY: the extracted text layer is not reliably newline-delimited (unpdf returns
 * the page as a mostly-flat run, and a page-break footer can land mid-table). The table parse
 * therefore scans the WHOLE blob for the row shape rather than iterating lines, and tolerates
 * the VIN being split by layout whitespace ("1FDUF4GY7BEA 38135").
 *
 * CROSS-FOOT: when the advice prints its own TOTAL, every draft carries
 * rawExtract.statedTotalCents so the existing line-sum guard (line-sum.ts, PR-3 guard 2) can
 * catch a whole-table mis-map — if the rows do not sum to the printed total the guard marks the
 * amounts unverified and match.ts caps them at 'ambiguous', so nothing auto-books.
 *
 * The order id is the ref (the join key), NOT the VENDPYMT payment number (Syngin's internal
 * id). Syngin prints the order with a "10" pad ("10397324"); normalizeRef collapses that.
 * payerLabel = "Syngin".
 */
import type { ReconAdapter, EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { AMOUNT_TOKEN_CENTS, adapterTag, parseAmountAtBoundary, parseDateAtBoundary } from "@/lib/recon-agent/adapters/types";

const NAME = "syngin-vendpymt";
const PAYER_LABEL = "Syngin";

/** The document signature: a VENDPYMT token anywhere. Without it this is not a Syngin advice. */
const VENDPYMT_RE = /VENDPYMT\s*\w+/i;
/** The order id: an "Order"/"Load"-prefixed number, else the first standalone run of
 *  ≥5 digits that ISN'T the VENDPYMT token's digits. (Legacy shape B.) */
const ORDER_RE = /(?:ORDER|LOAD)\s*#?\s*(\d{5,})/i;
const BARE_ID_RE = /\b(\d{6,})\b/g;
/** An amount: a $-led or bare decimal with 2 places. */
const AMOUNT_RE = /\$?\s*(\d{1,3}(?:,\d{3})*(?:\.\d{2})|\d+\.\d{2})/;
/** A date: M/D/Y or ISO. */
const DATE_RE = /(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/;

/**
 * ONE Transaction-Detail row: a M/D/YYYY date, the order reference, a free-text description
 * (the VIN, possibly split by layout whitespace), then 1–4 money columns. The row's PAYMENT
 * amount is the LAST of those columns — DISCOUNT is often blank, so the count varies and only
 * "last" is stable. The description is matched lazily and forbidden from containing a "$" so a
 * row can never swallow the next row's money.
 */
const TABLE_ROW_RE =
  new RegExp(String.raw`(\d{1,2}\/\d{1,2}\/\d{4})\s+(\d{5,})\s+([^$]{0,80}?)((?:\$\s?${AMOUNT_TOKEN_CENTS}\s*){1,4})`, "g");
/** Every money token inside a row's trailing amount block. */
const ROW_AMOUNT_RE = new RegExp(String.raw`\$\s?(${AMOUNT_TOKEN_CENTS})`, "g");
/** The advice's own printed total (the cross-foot target for the line-sum guard). */
const TOTAL_RE = new RegExp(String.raw`\bTOTAL\s*\$\s?(${AMOUNT_TOKEN_CENTS})`, "i");
/** The advice-level payment date, used when a row's own date is unreadable. */
const PAYMENT_DATE_RE = /PAYMENT\s*DATE\s*(\d{1,2}\/\d{1,2}\/\d{4})/i;

/**
 * Shape (A): the Transaction-Detail table. Returns [] when the blob carries no table rows, so
 * the caller can fall through to the legacy per-row shape.
 */
function parseTable(text: string): EvidenceDraft[] {
  const drafts: EvidenceDraft[] = [];
  const totalMatch = TOTAL_RE.exec(text);
  const statedTotal = totalMatch ? parseAmountAtBoundary(totalMatch[1]).cents : null;
  const adviceDate = PAYMENT_DATE_RE.exec(text)?.[1] ?? null;

  for (const m of text.matchAll(TABLE_ROW_RE)) {
    const [, rowDate, ref, , amountBlock] = m;
    const amounts = [...amountBlock.matchAll(ROW_AMOUNT_RE)].map((a) => a[1]);
    if (amounts.length === 0) continue;
    // The PAYMENT column is the last money on the row (DISCOUNT may be blank).
    const { cents, reject } = parseAmountAtBoundary(amounts[amounts.length - 1]);
    if (reject || cents === null) continue;
    drafts.push({
      payerLabel: PAYER_LABEL,
      claimedRef: ref,
      amountCents: cents,
      evidenceDate: parseDateAtBoundary(rowDate) ?? parseDateAtBoundary(adviceDate),
      parsedBy: adapterTag(NAME),
      rawExtract: {
        row: m[0].trim(),
        ref,
        amount: amounts[amounts.length - 1],
        amountColumns: amounts,
        date: rowDate,
        // PR-3 guard 2 reads this back to cross-foot the whole table against the advice's
        // own printed TOTAL — a mis-mapped column set can then never auto-book.
        ...(statedTotal !== null ? { statedTotalCents: statedTotal } : {}),
      },
    });
  }
  return drafts;
}

/** Shape (B): the legacy one-VENDPYMT-token-per-row form. */
function parseLegacyRows(text: string): EvidenceDraft[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  const drafts: EvidenceDraft[] = [];

  for (const line of lines) {
    if (!VENDPYMT_RE.test(line)) continue;

    // The order id (the ref). Prefer an explicit Order/Load prefix; else the first
    // bare ≥6-digit run that is not part of the VENDPYMT token.
    let ref: string | null = null;
    const orderMatch = ORDER_RE.exec(line);
    if (orderMatch) ref = orderMatch[1];
    else {
      // Strip the VENDPYMT token so its trailing digits aren't mistaken for the id.
      const withoutVendpymt = line.replace(VENDPYMT_RE, " ");
      const bare = withoutVendpymt.match(BARE_ID_RE);
      if (bare && bare.length > 0) ref = bare[0];
    }
    if (!ref) continue; // no order id → unmatchable, skip (roadmap §3 blank-id note)

    const amountMatch = AMOUNT_RE.exec(line);
    const amountRaw = amountMatch ? amountMatch[1] : null;
    const { cents, reject } = parseAmountAtBoundary(amountRaw);
    if (reject) continue;

    const dateMatch = DATE_RE.exec(line);
    drafts.push({
      payerLabel: PAYER_LABEL,
      claimedRef: ref,
      amountCents: cents,
      evidenceDate: parseDateAtBoundary(dateMatch ? dateMatch[1] : null),
      parsedBy: adapterTag(NAME),
      rawExtract: { line, ref, amount: amountRaw, date: dateMatch ? dateMatch[1] : null },
    });
  }
  return drafts;
}

function parse(text: string): EvidenceDraft[] {
  if (typeof text !== "string" || text.trim() === "") return [];
  // The VENDPYMT signature gates BOTH shapes — without it this is not a Syngin advice and the
  // table regex (a generic date/id/amount row) must never be let loose on another payer's doc.
  if (!VENDPYMT_RE.test(text)) return [];

  // The real table is tried FIRST: on a real advice the legacy path would otherwise match the
  // header block and emit one draft carrying the batch total (the defect this fix closes).
  const table = parseTable(text);
  if (table.length > 0) return table;
  return parseLegacyRows(text);
}

export const synginVendpymtAdapter: ReconAdapter = { name: NAME, parse };
