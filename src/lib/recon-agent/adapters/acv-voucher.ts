/**
 * REC-1 adapter — ACV / Metrogistics payment voucher (bill-line table).
 *
 * THE WRONG-FIELD MISS this kills (prod 2026-07-11, third occurrence — owner-caught):
 * these vouchers carry a header "Reference Number" (e.g. "00023657/207" — the payer's
 * internal remittance id, matching NOTHING in the TMS) above a bill-line TABLE where the
 * real identifiers live. The LLM fallback repeatedly extracted the header ref + total and
 * missed the table — a $440.00 payment for load 15828098 (gross exact) sat unmatched with
 * card copy blaming the owner's load id. Live text shape (tab/space-separated row):
 *
 *   Reference Number    Payment Date    Currency
 *   00023657/207        7/9/2026        USD
 *   Date        Bill #             Order ID    VIN                 Make     Model     Amount Due  Payment Amt
 *   7/8/2026    Bill #15828098-T   98599148    2LMPJ8KP2MBL18338   Lincoln  Nautilus  $440.00     $440.00
 *
 * One evidence row PER BILL LINE: claimedRef = the Bill # (with its "-T" suffix —
 * normalizeRef strips it, the #225 rule), amountCents = the LAST $-amount on the line
 * (Payment Amt — the rightmost column; Amount Due sits before it), evidenceDate = the
 * header Payment Date (when the credit lands; falls back to the line date). The header
 * Reference Number + the line's Order ID/VIN ride in rawExtract for audit — never as the
 * match key. payerLabel is left null: the DKIM/SPF-gated sender-domain fallback fills it
 * on the email path, and signal-2 name matching resolves a pasted voucher.
 *
 * Recognition (returns [] otherwise): at least one line carrying "Bill #<digits>[-T]"
 * AND a $-amount. Registered BEFORE free-text/llm-fallback (more specific). Pure.
 */
import type { ReconAdapter, EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { AMOUNT_TOKEN, AMOUNT_TOKEN_CENTS, adapterTag, parseAmountAtBoundary, parseDateAtBoundary } from "@/lib/recon-agent/adapters/types";

const NAME = "acv-voucher";
const PAYER_LABEL = "Unknown Payer";

/** Every bill token, WITH its offset — the parse segments the blob on these rather than on
 *  newlines. WHY (audit 2026-08-03): the emailed ACV voucher is an HTML table whose text
 *  conversion is ONE flat run, so a line-based loop saw a single "line", matched only the
 *  FIRST bill, and took the LAST $-amount in the whole document — the voucher TOTAL. A
 *  6-bill voucher became one draft carrying the batch total; six real payments ($1,655 of
 *  open invoices) were never booked. Segmenting on the bill token reads every row in both
 *  the flat and the newline-separated shape. */
const BILL_GLOBAL_RE = /Bill\s*#\s*(\d{6,}(?:-T)?)/gi;
/** The flattened voucher's stated total: "… $225.00 Amount $225.00 For inquiries …". The
 *  "Amount Due" column header never matches (it is followed by a word, not a "$"). */
const FLAT_TOTAL_RE = new RegExp(String.raw`\bAmount\s+\$\s*(${AMOUNT_TOKEN_CENTS})`, "gi");
/** A row date sitting immediately BEFORE its bill token ("7/27/2026 Bill #15943983-T"). */
const DATE_BEFORE_BILL_RE = /(\d{1,2}\/\d{1,2}\/\d{2,4})\s*$/;
/** Every $-amount on a line — the LAST one is the Payment Amt column (rightmost). */
const AMOUNTS_RE = new RegExp(String.raw`\$\s*(${AMOUNT_TOKEN})`, "g");
/** A leading line date ("7/8/2026") — the bill's own date, the evidenceDate fallback. */
const LINE_DATE_RE = /^(\d{1,2}\/\d{1,2}\/\d{2,4})\b/;
/** The header "Payment Date" — its VALUE line follows the label line (or shares it). The
 *  value shape is a bare date near the header ref line ("00023657/207    7/9/2026    USD"). */
const HEADER_DATE_RE = /^\S+\/\S+\s+(\d{1,2}\/\d{1,2}\/\d{2,4})\s+[A-Z]{3}\b/m;
/** The header reference ("00023657/207") — audit metadata only, NEVER the match key. */
const HEADER_REF_RE = /^(\d{5,}\/\d{1,4})\b/m;
/** The same header reference in the FLATTENED shape, where nothing sits at a line start:
 *  "… Reference Number Payment Date Currency 00023942/269 7/27/2026 USD …". Audit metadata
 *  only — it is the payer's remittance id and must NEVER become the match key (that is the
 *  wrong-field trap this adapter exists to kill). */
const FLAT_HEADER_REF_RE = /Reference\s+Number\b[^\d]{0,40}(\d{5,}\/\d{1,4})\b/i;
/** A VIN token on the bill line (audit metadata; the matcher's VIN path reads Load.vin
 *  from the REF, so the VIN here is context only). */
const VIN_RE = /\b([A-HJ-NPR-Z0-9]{17})\b/;
/** The voucher's STATED total: a line that is JUST an "Amount" label + a single $-amount
 *  ("     Amount    $440.00"). This is the document-level total (guard 2 cross-foots the
 *  bill-line sum against it). Anchored so a bill-line row (which starts with a date + "Bill
 *  #") never matches — only a label-only total line. The last $-amount on such a line wins
 *  (the header "Bill To / Remittance Note / AMOUNT" row is a HEADER, not this label line). */
const STATED_TOTAL_RE = new RegExp(String.raw`^\s*Amount\s+.*?\$\s*(${AMOUNT_TOKEN})\s*$`, "im");

function parse(text: string): EvidenceDraft[] {
  if (typeof text !== "string" || text.trim() === "") return [];

  const headerRef = HEADER_REF_RE.exec(text)?.[1] ?? FLAT_HEADER_REF_RE.exec(text)?.[1] ?? null;
  const headerDate = HEADER_DATE_RE.exec(text)?.[1] ?? null;
  const headerDateISO = headerDate ? parseDateAtBoundary(headerDate) : null;

  // STATED TOTAL (guard 2): the voucher's "Amount    $440.00" total line, integer cents or
  // null when absent/unreadable. Stamped on every draft's rawExtract so the line-sum
  // cross-foot can catch a whole-table column mis-map (sum of Payment Amt != stated total).
  // The label-anchored total works on the newline shape; the flattened shape needs its own
  // pass. Last "Amount $X" wins — earlier ones are column headers ("Amount Due"), which
  // never match because they are followed by a word rather than a "$".
  let totalMatch = STATED_TOTAL_RE.exec(text)?.[1] ?? null;
  if (totalMatch == null) {
    const flat = [...text.matchAll(FLAT_TOTAL_RE)];
    totalMatch = flat.length > 0 ? flat[flat.length - 1][1] : null;
  }
  const statedTotal = parseAmountAtBoundary(totalMatch);
  const statedTotalCents = statedTotal.reject ? null : statedTotal.cents;

  const drafts: EvidenceDraft[] = [];
  // Segment on the BILL token: each row runs from its "Bill #" to the next one (or to the
  // document total / end). This reads the flattened HTML voucher and the newline-separated
  // paste identically — neither shape can collapse the table into a single batch-total row.
  const bills = [...text.matchAll(BILL_GLOBAL_RE)];
  for (let i = 0; i < bills.length; i++) {
    const bill = bills[i];
    const start = (bill.index ?? 0) + bill[0].length;
    const end = i + 1 < bills.length ? bills[i + 1].index ?? text.length : text.length;
    let segment = text.slice(start, end);
    // The LAST row must not swallow the voucher's own total line that follows the table.
    const totalAt = segment.search(/\bAmount\s+\$/i);
    if (totalAt >= 0) segment = segment.slice(0, totalAt);

    // Payment Amt = the LAST $-amount in this row's own segment (Amount Due precedes it).
    const amounts = [...segment.matchAll(AMOUNTS_RE)];
    if (amounts.length === 0) continue;
    const { cents, reject } = parseAmountAtBoundary(amounts[amounts.length - 1][1]);
    if (reject || cents == null) continue;

    // The row's own date sits just BEFORE its bill token; fall back to the line-leading form.
    const before = text.slice(Math.max(0, (bill.index ?? 0) - 24), bill.index ?? 0);
    const lineDate =
      DATE_BEFORE_BILL_RE.exec(before)?.[1] ?? LINE_DATE_RE.exec(before.trim())?.[1] ?? null;

    drafts.push({
      // "Unknown Payer" = the no-payer sentinel the DKIM/SPF-gated sender-domain fallback
      // (email path) replaces; a pasted voucher resolves via signal-2 name matching.
      payerLabel: PAYER_LABEL,
      claimedRef: bill[1], // "15828098-T" — normalizeRef strips the -T (rule #225)
      amountCents: cents,
      evidenceDate: headerDateISO ?? (lineDate ? parseDateAtBoundary(lineDate) : null),
      parsedBy: adapterTag(NAME),
      rawExtract: {
        billNumber: bill[1],
        headerReference: headerRef, // the wrong-field trap, kept for audit only
        vin: VIN_RE.exec(segment)?.[1] ?? null,
        source: "acv-voucher-bill-line",
        // The verbatim row this draft was read from — the audit trail cites it so a human can
        // re-verify the payment against the document without re-running anything.
        row: `${bill[0]}${segment}`.replace(/\s+/g, " ").trim().slice(0, 300),
        // The document's STATED total (guard 2 cross-foot). Same on every draft from this
        // blob; null when the voucher stated none. Integer cents (NEVER 0 — parseAmount…
        // rejects a $0 total to null). Not a match signal — audit metadata (like headerRef).
        ...(statedTotalCents != null ? { statedTotalCents } : {}),
      },
    });
  }
  return drafts;
}

export const acvVoucherAdapter: ReconAdapter = { name: NAME, parse };
