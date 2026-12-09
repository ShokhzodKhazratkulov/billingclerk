/**
 * REC-1 adapter — free-text remittance (roadmap §3, L1): Anew / Sherpa / TurnTime.
 * These pay via a prose email ("Payment was sent on 8/22 for order #575112 — $1,200").
 * There is NO table; the fields are embedded in a sentence. The roadmap marks these
 * "partial — regex", low volume (T1). This is the LAST adapter tried (least specific),
 * and it is DELIBERATELY CONSERVATIVE: it emits a draft ONLY when an order-id-like
 * token AND a $-amount appear in the SAME line (proximity), so ordinary prose without
 * a payment claim yields [] and falls through to the LLM fallback.
 *
 * Realistic fixture shape (from the roadmap's description — free-text "payment was
 * sent on 8/22"):
 *   Hi, payment was sent on 8/22/2026 for order #575112 in the amount of $1,200.00.
 *   Order 883210 was also paid, $950.00, on 08/23/2026.
 *
 * Recognition: per line, require BOTH an explicit order-id KEYWORD token ("order/
 * load/ref/invoice #<id>") AND a $-led amount. A line with only one is skipped.
 * The bare "#<id>" form is DELIBERATELY NOT accepted (F3): a `#`+`$` co-occurrence
 * fires on ordinary prose like "Ticket #10432 resolved — your $25 credit is applied.",
 * manufacturing a spurious per-load claim. Only the keyword form carries enough
 * payment-intent signal; anything weaker is escalated to the LLM fallback (roadmap
 * law: escalate the ambiguous, automate the certain). payerLabel = "Unknown Payer"
 * (free-text rarely self-identifies cleanly; signal-2 resolves it).
 */
import type { ReconAdapter, EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { AMOUNT_TOKEN, adapterTag, parseAmountAtBoundary, parseDateAtBoundary } from "@/lib/recon-agent/adapters/types";
import { NEGATIVE_OUTCOME_RE, isNegativeDocumentBlob } from "@/lib/recon-agent/noise-classify";

const NAME = "free-text";
const PAYER_LABEL = "Unknown Payer";

/** An order-id token: an EXPLICIT keyword form only ("order/load/ref/invoice #<id>",
 *  id = digits or a dashed id). The bare "#<id>" form is intentionally excluded (F3)
 *  — it fires on non-remittance prose ("Ticket #10432 … $25 credit"). The id is read WHOLE or
 *  not at all: "Invoice #99955F4-0004" (a Stripe receipt for our own ELD subscription) is not
 *  invoice 99955. A label word between keyword and id ("LOAD ID 11312483", "Invoice number …",
 *  "Order ID: 55899") is deliberately NOT read: measured on the full mailbox (billing audit
 *  2026-09-10) it admitted one real document, a cheque copy, and nineteen false claims — our own
 *  receipts, PennDOT paperwork, load-assignment e-signatures, "Available Load" offers. */
const KEYWORD_ID_RE = /(?:ORDER|LOAD|REF|INVOICE|INV)\s*#?\s*(\d[\d-]{3,})(?![A-Za-z0-9])/i;
/** LOAD-OFFER veto (golden-corpus catch, 2026-07-11): a load-board OFFER line ("ACERTUS
 *  order 17552383 available for $1,600") carries the exact id+$ shape of a payment claim
 *  but is an invitation, not money — and its amount IS verbatim, so the PR-3 guard can't
 *  flag it. Offer vocabulary on the claim line kills the line. Deliberately narrow:
 *  "posted"/"funds available" style REAL payment prose stays out of this list.
 *  Extended 2026-09-10 with the offer phrasing ACERTUS actually uses (full-mailbox sweep):
 *  "currently posted AT $575 … a little negotiable", "we need help transporting … paying $450
 *  on order 17541017" — still narrow: bare "posted" (a payment posted) stays legal.
 *  A PDF text layer or a flattened HTML body is ONE line, so these words veto the whole blob
 *  (which then goes to the LLM fallback, not the bin). Bare "need help" was too wide for that
 *  (Opus review, same day: a support footer's "Need help?" killed a real "we have sent you a
 *  payment" notice), so it is gone — the offer phrasing is "need transport" / "help
 *  transporting". "paying" stays broad on measurement: a real transport order reads "the rate we
 *  are paying them", while a remittance phrased with it ("we are paying invoice …") only exists
 *  as a hypothetical and would reach the LLM fallback. */
const OFFER_LINE_RE = /\b(?:available\s+for|avail\s+for|offer(?:ed|ing)?\s+(?:at|for)?|bid|up\s+for\s+grabs|first\s+come|posted\s+at|paying|negotiable|looking\s+for\s+(?:some\s+)?help|need\s+transport|help\s+transporting)\b/i;
/** PAYMENT-ASSERTION requirement (billing audit 2026-09-10, C-16). A payment claim says money
 *  MOVED — "paid", "payment was sent", "remitted", "deposited", "ACH". Measured on the full
 *  jkxlogistics mailbox (17,041 messages): every real free-text payment line carries one
 *  (Montway "we have sent you a payment of $400 for Order #3376456"), while the ACERTUS load
 *  offers this adapter misread as money carry none ("This is currently posted at $575 … on load
 *  16671327"). "paying" is deliberately absent: it is the offer verb ("paying $450 on order
 *  17541017"), not the paid one. */
const PAYMENT_ASSERTION_RE = /\b(?:paid|payments?|remit(?:ted|tance)|deposit(?:ed)?|ach|wired?|cheque|sent)\b|\bcheck\s*#\s*\d/i;
/** Words that LOOK like the assertion but assert nothing: a mail-client signature ("Sent from my
 *  iPhone") and a PROMISE ("will be paid on 9/15", "scheduled for payment") — money that has not
 *  moved yet (gatekeep panel 2026-09-10). The signature is removed before the assertion test; a
 *  promise vetoes the line. */
const SIGNATURE_RE = /\bsent\s+from\s+my\b.*$/i;
const PROMISE_RE = /\b(?:will\s+be|to\s+be|scheduled\s+to\s+be)\s+(?:paid|sent|remitted|deposited)\b|\bscheduled\s+for\s+payment\b/i;
/** NON-REMITTANCE veto (same audit): the id+$ shape inside a rate confirmation ("LOAD # … $900.00
 *  TOTAL PAY $900.00 PAYMENT TERMS ACH 10 business days") or an invoice addressed TO us ("Invoice
 *  # 203608584 DUE FROM REMIT PAYMENT TO …") passes the assertion test on "payment"/"ACH" yet
 *  names money that has not moved. Their own vocabulary kills the line. Also a vendor's bill to us
 *  ("Payment due upon delivery") and a bank statement ("Beginning balance on July 1 $3,880.14"),
 *  both read as payments by the full-mailbox replay, and the dispatch vocabulary the Opus re-review
 *  found on rate cons, load assignments and offers ("Payment Term: 2-DAY ACH", "Total Cost",
 *  "To receive payment: send BOLs", "E-Signature", "Payment Type: Invoice", "you will be charged
 *  $250.00"). */
const NON_REMITTANCE_LINE_RE = /\b(?:total\s+(?:carrier\s+)?(?:pay|cost|rate)|pay(?:ment)?\s+terms?|payment\s+type|to\s+receive\s+payment|e-?signature|will\s+be\s+charged|contract\s+and\s+manifest|rate\s+confirmation|remit\s+payment\s+to|due\s+from|payment\s+due|please\s+remit|(?:beginning|ending)\s+balance)\b/i;
/** A $-led amount (require the $ so a bare id number isn't read as money). */
const DOLLAR_AMOUNT_RE = new RegExp(String.raw`\$\s*(${AMOUNT_TOKEN})`);
/** A standalone date — never the tail of an id ("002195-1" holds "95-1"). */
const DATE_RE = /(?<![\d/-])(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?)(?![\d/-])/g;

/** The line's first REAL date: a standalone token that parses as a calendar day. The first raw
 *  match used to win even when it was an id's tail ("002195-1" holds "95-1"), which left the
 *  claim undated. Prose puts the payment date first ("On 09/05 we sent payment for load #12345
 *  delivered 08/20 …"), so first-real beats nearest-to-the-amount (Opus re-review). */
function firstRealDate(line: string): string | null {
  for (const m of line.matchAll(DATE_RE)) {
    if (parseDateAtBoundary(m[1]) !== null) return m[1];
  }
  return null;
}

function parse(text: string): EvidenceDraft[] {
  if (typeof text !== "string" || text.trim() === "") return [];
  // NEGATIVE-DOCUMENT veto (PR-5 — decline / void-cancellation / chargeback-reversal /
  // quote-estimate / payment-failure), TWO granularities (skeptic-caught: a whole-body veto
  // dropped real batch remittances that list one cancelled/declined sibling among PAID lines):
  //   1. blob-level ONLY when the HEADLINE (poller's "Subject: …" line / first line) announces
  //      the negative document — the live "Your request for Load 5682436 was declined" shape
  //      (and now "Payment #4471 was voided", "Chargeback initiated on 5099", "Quote #123 for
  //      $1,600"), where the id+$ sit on clean lines far from the negative words;
  //   2. line-level below: a LINE that itself reads as a DECLINE never becomes a draft, while
  //      its paid siblings still parse. NOTE the per-LINE veto stays DECLINE-only
  //      (NEGATIVE_OUTCOME_RE) — "cancelled/voided/reversed" are NOT per-line verbs, because a
  //      batch remittance routinely lists a cancelled sibling line among paid ones (that line's
  //      lack of an ORDER/LOAD-keyword+$ claim, or its own decline words, already skip it).
  if (isNegativeDocumentBlob(text)) return [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  const drafts: EvidenceDraft[] = [];

  for (const line of lines) {
    // The poller's "Subject: …" metadata line is NEVER a free-text claim line (golden-
    // corpus catch: an ACERTUS load-OFFER subject "order 17552383 available for $1,600"
    // manufactured a $1,600 remittance). Subjects announce; bodies remit. The subject-
    // ANCHORED adapters (acertus-confirmation, montway-reply) own subject semantics and
    // run BEFORE this one, so nothing legitimate is lost by skipping it here.
    if (/^subject:/i.test(line)) continue;

    // Amount FIRST — a payment claim always states a $-amount. No $ → not a claim line.
    const amountMatch = DOLLAR_AMOUNT_RE.exec(line);
    if (!amountMatch) continue;

    // Order id — the EXPLICIT keyword form only (F3: a bare #id is too weak, fires on
    // prose). No keyword id → skip; a $-amount alone is not a per-load payment claim.
    const kw = KEYWORD_ID_RE.exec(line);
    const ref = kw ? kw[1] : null;
    if (!ref) continue;

    // Line-level negative veto (granularity 2): "Your payment request was rejected for
    // Order #575112, $1,200.00" reads as a decline ON THE SAME LINE as its id+$ — never a
    // claim. Sibling PAID lines in the same blob are untouched.
    if (NEGATIVE_OUTCOME_RE.test(line)) continue;

    // LOAD-OFFER veto: offer vocabulary on the claim line ("available for $1,600") means
    // an invitation to haul, not a payment — skip the line (collection-first: the rest of
    // the blob still parses; a genuinely paid sibling line is untouched).
    if (OFFER_LINE_RE.test(line)) continue;

    // PAYMENT-ASSERTION + NON-REMITTANCE (2026-09-10): the line must say money moved, and must
    // not be a rate confirmation or an invoice addressed to us.
    // A production PDF text layer is ONE line per document (read-pdf-text), so for an attachment
    // these same-line tests are whole-document tests — which is why a rate-con's vocabulary
    // anywhere on it vetoes the claim.
    if (!PAYMENT_ASSERTION_RE.test(line.replace(SIGNATURE_RE, "")) || NON_REMITTANCE_LINE_RE.test(line) || PROMISE_RE.test(line)) continue;

    const { cents, reject } = parseAmountAtBoundary(amountMatch[1]);
    if (reject || cents == null) continue; // free-text: require a real amount (no null-amount rows)

    const date = firstRealDate(line);
    drafts.push({
      payerLabel: PAYER_LABEL,
      claimedRef: ref,
      amountCents: cents,
      evidenceDate: parseDateAtBoundary(date),
      parsedBy: adapterTag(NAME),
      rawExtract: { line, ref, amount: amountMatch[1], date },
    });
  }
  return drafts;
}

export const freeTextAdapter: ReconAdapter = { name: NAME, parse };
