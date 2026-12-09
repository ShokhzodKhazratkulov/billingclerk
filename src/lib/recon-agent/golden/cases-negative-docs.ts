/**
 * Golden corpus — NEGATIVE-DOCUMENT + related failure-class cases (decline notices, void/
 * cancellation, chargeback/reversal, quote/estimate, payment-failure, and the adversarial
 * positives that must NOT be vetoed). Split from ./manifest.ts to stay under the LOC ceiling;
 * see manifest.ts for the corpus-wide explanatory contract. Content here is byte-identical to
 * the original manifest.ts entries — only the file location changed.
 */
import { d, tag, type GoldenCase } from "./manifest-types";

export const NEGATIVE_DOC_CASES: GoldenCase[] = [
  // ── failure-class: decline-notice (subject-anchored veto → intake returns 0) ──────────────
  {
    file: "synth-decline-notice-load-request.txt",
    category: "failure-class:decline-notice",
    status: "locked",
    decline: true,
    negativeDocClass: "decline",
    drafts: [],
    note: "Prod 2026-07-11 verbatim: 'Your request for Load 5682436 was declined … Requested Payment $550'. NO money moved. Headline decline → intake returns 0; free-text/LLM must not fabricate a $550 row.",
  },
  {
    file: "synth-decline-known-payer.txt",
    category: "failure-class:decline-notice",
    status: "locked",
    decline: true,
    negativeDocClass: "decline",
    drafts: [],
    note: "Known-payer decline: 'Payment request rejected for order 17599999 … $425.00'. Negative-outcome subject beats tier-1 payer intent → 0 rows.",
  },
  // ── negative-doc: VOID / CANCELLATION CONFIRMATION (PR-5, headline-anchored) ──────────────
  // A notice that a payment which WAS issued has now been voided/cancelled/reversed — money
  // clawed back, the OPPOSITE of a remittance. "cancelled" is a veto verb HERE ONLY because the
  // classifier is HEADLINE-anchored; it is NOT in the per-LINE NEGATIVE_OUTCOME_RE (batch law).
  {
    file: "synth-void-payment-confirmation.txt",
    category: "negative-doc:void-cancellation",
    status: "locked",
    negativeDocClass: "void-cancellation",
    drafts: [],
    note: "Void confirmation: 'Payment #4471 has been voided' (order 17660012, $1,375.00). Body carries the positive token 'Direct deposit' — intent-conditioned vetoes fail, only the headline anchor is safe. NO money moved → 0 rows; the LLM fallback must not fabricate a $1,375 claim.",
  },
  {
    file: "synth-void-cancellation-of-check.txt",
    category: "negative-doc:void-cancellation",
    status: "locked",
    negativeDocClass: "void-cancellation",
    drafts: [],
    note: "Cancellation confirmation: 'Cancellation of payment for load 31577-40021' + body 'was cancelled and reversed'. Load id + $825.50 present yet no money moved → 0 rows.",
  },
  // ── negative-doc: CHARGEBACK / REVERSAL / FUNDS-RECALL (PR-5) ─────────────────────────────
  {
    file: "synth-chargeback-initiated.txt",
    category: "negative-doc:chargeback-reversal",
    status: "locked",
    negativeDocClass: "chargeback-reversal",
    drafts: [],
    note: "Chargeback: 'Chargeback initiated on invoice 5099' (order 17601234, $2,100.00, 'funds have been recalled'). Money went the WRONG way → 0 rows.",
  },
  {
    file: "synth-chargeback-ach-return-nsf.txt",
    category: "negative-doc:chargeback-reversal",
    status: "locked",
    negativeDocClass: "chargeback-reversal",
    drafts: [],
    note: "ACH return / NSF: 'Returned payment - NSF for order 883311' ($940.00 withdrawn). A returned payment is not inbound money → 0 rows.",
  },
  // ── negative-doc: QUOTE / ESTIMATE / RATE-CONFIRMATION (PR-5, blob complement to PR-4) ────
  // RATE CONS ARE NOT REMITTANCES. Complements PR-4's per-LINE free-text offer veto at the BLOB
  // level: a headline announcing a quote/estimate/rate-con is a PRICE OFFER, not a payment.
  {
    file: "synth-quote-for-load.txt",
    category: "negative-doc:quote-estimate",
    status: "locked",
    negativeDocClass: "quote-estimate",
    drafts: [],
    note: "Quote doc: 'Quote #123 for $1,600' (order 17552383, 'This is an estimate only'). A price offer, not a payment → 0 rows; the LLM fallback must not fabricate a $1,600 remittance from a quote.",
  },
  {
    file: "synth-rate-confirmation-doc.txt",
    category: "negative-doc:quote-estimate",
    status: "locked",
    negativeDocClass: "quote-estimate",
    drafts: [],
    note: "Rate confirmation: 'Rate confirmation for order 17588090' (agreed rate $1,450.00, 'sign and return to accept'). A rate-con is legit ops mail that yields zero drafts anyway; the veto's job is blocking the LLM fallback from fabricating → 0 rows.",
  },
  // ── negative-doc: PAYMENT-FAILURE (PR-5) ─────────────────────────────────────────────────
  {
    file: "synth-payment-failed-notice.txt",
    category: "negative-doc:payment-failure",
    status: "locked",
    negativeDocClass: "payment-failure",
    drafts: [],
    note: "Payment failure: 'Payment failed for invoice 5142' (order 17612001, $1,210.00, 'could not be processed'). The transaction failed to complete → 0 rows.",
  },
  {
    file: "synth-payment-could-not-be-processed.txt",
    category: "negative-doc:payment-failure",
    status: "locked",
    negativeDocClass: "payment-failure",
    drafts: [],
    note: "Payment failure: 'We could not process your payment' (order 17633455, $760.00, 'Insufficient funds'). No money moved → 0 rows.",
  },
  // ── negative-doc: ADVERSARIAL POSITIVES (MUST NOT be vetoed) — the most important fixtures ──
  // These are the skeptic-class that killed the first whole-body veto: real payments carrying a
  // negative TOKEN. Headline anchoring keeps them positive — the classifier returns class null
  // and the paid lines parse. If a future veto over-reaches, these flip to 0 drafts and fail.
  {
    file: "synth-remittance-voided-sibling.txt",
    category: "negative-doc:adversarial-positive",
    status: "locked",
    negativeDocClass: null,
    drafts: [
      d("Unknown Payer", "661001", 130000, "2026-09-01", tag("free-text"), false),
      d("Unknown Payer", "661003", 87500, "2026-09-01", tag("free-text"), false),
    ],
    note: "ADVERSARIAL POSITIVE: a batch remittance ('Remittance Advice' subject) listing a VOIDED sibling ('Order #661002 was voided - no payment') among PAID lines. The subject is not a void confirmation, so class=null; the two paid lines ($1,300.00 + $875.00) parse; the voided line is skipped (no keyword-id+$ claim). HAND-VERIFIED. This is the batch-sibling law that forbids 'voided/cancelled' as a per-LINE veto verb.",
  },
  {
    file: "synth-remittance-reversal-in-subject.txt",
    category: "negative-doc:adversarial-positive",
    status: "locked",
    negativeDocClass: null,
    drafts: [
      d("Unknown Payer", "772210", 115000, "2026-09-03", tag("free-text"), false),
      d("Unknown Payer", "772211", 105000, "2026-09-03", tag("free-text"), false),
    ],
    note: "ADVERSARIAL POSITIVE: subject 'Payment including reversal of earlier shortpay' contains the token 'reversal' but the body is a REAL payment table. 'reversal of earlier shortpay' is not a 'reversal of <payment-noun>' shape, so class=null; both paid lines ($1,150.00 + $1,050.00) parse. HAND-VERIFIED. Proves the chargeback/void regexes require a payment NOUN, not the bare token.",
  },
  {
    file: "synth-paid-notice-mentions-quote-accepted.txt",
    category: "negative-doc:adversarial-positive",
    status: "locked",
    negativeDocClass: null,
    drafts: [d("Unknown Payer", "883420", 142500, "2026-09-04", tag("free-text"), false)],
    note: "ADVERSARIAL POSITIVE: subject 'Payment sent for order 883420' with body 'your quote was accepted and payment has been issued'. The QUOTE mention is in the body, not the headline, so class=null; the paid line ($1,425.00) parses. HAND-VERIFIED. Proves quote-estimate is headline-anchored, not body-token.",
  },
  // ── negative-doc: the SKEPTIC KILL-LIST (adversarial-review rework) ────────────────────────
  // A measured skeptic run showed the FIRST cut of the family regexes (token-presence, not
  // outcome-shape) vetoing 17/26 realistic REMITTANCE headlines. These five pin the fix: the
  // POSITIVE-SETTLEMENT headline override + primary-predicate (linking-verb) arm shapes. Every
  // one is a REAL payment carrying a negative token in its HEADLINE — class must be null and
  // the paid line must parse.
  {
    file: "synth-adv-positive-nsf-fee-deducted.txt",
    category: "negative-doc:adversarial-positive",
    status: "locked",
    negativeDocClass: null,
    drafts: [d("Unknown Payer", "990011", 115000, "2026-09-05", tag("free-text"), false)],
    note: "SKEPTIC KILL #1: 'Payment confirmation — NSF fee deducted'. The first-cut bare-'nsf' chargeback arm vetoed this REAL payment. Shape-tightened arms don't fire ('NSF fee deducted' is no outcome predicate); the $1,150.00 paid line parses, the $25.00 fee line (no keyword id) is skipped. HAND-VERIFIED.",
  },
  {
    file: "synth-adv-positive-quote-accepted-payment-sent.txt",
    category: "negative-doc:adversarial-positive",
    status: "locked",
    negativeDocClass: null,
    drafts: [d("Unknown Payer", "4412", 160000, "2026-09-06", tag("free-text"), false)],
    note: "SKEPTIC KILL: 'Quote 4412 accepted — payment sent $1,600'. The first-cut quote token arm vetoed this settlement of an accepted quote. POSITIVE_SETTLEMENT override ('payment sent') wins; the $1,600.00 line parses. HAND-VERIFIED.",
  },
  {
    file: "synth-adv-positive-nsf-resolved-paid.txt",
    category: "negative-doc:adversarial-positive",
    status: "locked",
    negativeDocClass: null,
    drafts: [d("Unknown Payer", "556677", 90000, "2026-09-06", tag("free-text"), false)],
    note: "SKEPTIC KILL: 'Remittance — insufficient funds issue resolved, paid $900'. The first-cut bare-'insufficient funds' failure arm vetoed this REAL payment. Override ('paid') wins + the bare-token arm is gone; the $900.00 line parses. HAND-VERIFIED.",
  },
  {
    file: "synth-adv-positive-replaces-voided-check.txt",
    category: "negative-doc:adversarial-positive",
    status: "locked",
    negativeDocClass: null,
    drafts: [d("Unknown Payer", "778001", 65000, "2026-09-07", tag("free-text"), false)],
    note: "SKEPTIC KILL: 'ACH payment — replaces the voided check from last week' — a REISSUE (real money). The first-cut 'voided <noun>' no-linking-verb arm vetoed it; that arm is REMOVED (void now requires 'was/has been voided' or 'cancellation OF payment'). The $650.00 line parses. HAND-VERIFIED.",
  },
  {
    file: "synth-adv-positive-paste-estimate-paid.txt",
    category: "negative-doc:adversarial-positive",
    status: "locked",
    negativeDocClass: null,
    drafts: [d("Unknown Payer", "5533", 170000, "2026-09-08", tag("free-text"), false)],
    note: "SKEPTIC KILL (paste path — NO Subject: line, first line is the headline): 'Estimate #5533 - $1,700 paid'. Override ('paid') beats the quote arm-A shape match. The $1,700.00 line parses. HAND-VERIFIED.",
  },
  // ── failure-class: quoted-reply echo (stripQuotedReply → 0) ───────────────────────────────
  {
    file: "roadana-audit-triumphpay-com-re-payment-update-a1t-a1t71j.txt",
    category: "failure-class:quoted-reply-echo",
    status: "locked",
    stripChanges: true,
    drafts: [],
    note: "THE precision-v2 fixture. Roadana 'Re: Payment Update' quotes OUR OWN chase ('> #31422-09568  $ 525.00'). The $525.00 is OURS, not a Roadana claim. stripQuotedReply cuts the attribution + '>' lines → ZERO drafts. Without it, free-text/LLM would fabricate two $525 Roadana claims.",
  },
  // ── failure-class: quoted-reply echo, OUTLOOK header block (captured) ────────────────────
  {
    file: "operations-directconnectlogistix-com-re-unpaid-invoice-notice-dcl810.txt",
    category: "failure-class:quoted-reply-echo",
    status: "locked",
    stripChanges: true,
    drafts: [],
    // MEASURED, not assumed: the real email carries a 10-character zero-width padding run
    // (Outlook's own separator), which is over the scanner's deliberate density threshold of 8
    // (injection-scan.ts detector 2, pinned by skeptic B5a/B5b). It is benign padding. Adapters
    // yield ZERO drafts, and the zero-comprehension AGENT FALLBACK reads the same stripped text
    // (agent-intake.ts emailText) and carries the caller's provenance stamp, so the needs-review
    // downgrade applies on that path too. Recorded here rather than quietly retuning a security
    // tripwire inside a billing-audit change.
    injectionSuspicious: true,
    note: "BILLING AUDIT 2026-08-17. A Direct Connect Logistix reply quotes OUR OWN dunning email under an Outlook/Exchange header block ('From: … / Sent: … / To: … / Subject: …') — no '>' markers, no 'wrote:' attribution, so stripQuotedReply did not cut it and free-text read our own line '- Load 5682436: $450.00, due Jul 17, 2026' as a DCL payment claim. The reply in fact says the OPPOSITE ('paperwork was received 8/4. Please check your triumph pay account' = not yet paid). The audit's booking run would have marked an unpaid invoice Paid. Fix: isOutlookHeaderBlock in quoted-reply.ts cuts at a From: line corroborated by Sent:/Date: AND To:/Cc:/Subject:. ZERO drafts is the correct output. HAND-VERIFIED.",
  },
  // ── failure-class: load-offer false-positive (captured) — FIXED same-day ─────────────────
  {
    file: "dispatch-acertusdelivers-com-acertus-order-1755238-9dcx5t.txt",
    category: "failure-class:load-offer-false-positive",
    status: "locked",
    stripChanges: true,
    drafts: [],
    note: "FIXED same-day (golden-corpus catch): a LOAD OFFER ('ACERTUS order 17552383 available for $1,600') is an invitation, not money — free-text fired on the Subject line and fabricated a $1,600 remittance the verbatim guard could not flag. Fix: free-text skips the Subject: metadata line AND vetoes offer vocabulary ('available for'/'offered at'/'bid') on a claim line. ZERO drafts is the correct output.",
  },
  {
    file: "acertusdelivers-com-help-with-load-offer-posted-at.txt",
    category: "failure-class:load-offer-false-positive",
    status: "locked",
    negativeDocClass: "load-offer",
    drafts: [],
    note: "REAL ACERTUS load OFFER (2026-04-02): 'looking for some help transporting … on load 16671327. This is currently posted at $575 and is a little negotiable.' free-text read it as a $575 PAYMENT for load 16671327 (full-mailbox sweep 2026-09-10: 4 such offers). Fixed: a free-text claim must assert that money moved (paid/payment/remitted/deposited/ACH/sent), and 'posted at'/'negotiable' are offer vocabulary. ZERO drafts is correct.",
  },
  {
    file: "acertusdelivers-com-need-transport-offer-paying.txt",
    category: "failure-class:load-offer-false-positive",
    status: "locked",
    negativeDocClass: "load-offer",
    drafts: [],
    note: "REAL ACERTUS load OFFER (2026-06-29): 'We need help transporting an Audi Q5 … paying $450 for only $275 miles on order 17541017'. free-text claimed a $450 payment for order 17541017 — had JKX accepted the load at $450 it would have matched ref + payer + amount exactly and been proposed as PAID before pickup. 'paying' is the offer verb, not the paid one. ZERO drafts is correct.",
  },
  {
    file: "coxautoinc-com-manheim-sale-documents-invoice.txt",
    category: "noise:purchase-receipt",
    status: "locked",
    drafts: [],
    note: "REAL Manheim 'Sale Documents' invoice attachment (2026-06-30): 'Invoice # 203608584 DUE FROM REMIT PAYMENT TO … INVOICE TYPE Transportation … $351' — a bill ADDRESSED TO a buyer, not money paid to JKX. free-text read it as a $351 payment. 'due from' / 'remit payment to' / 'payment due date' are invoice vocabulary. ZERO drafts is correct.",
  },
  {
    file: "crclogistics-us-rate-confirmation-attachment.txt",
    category: "noise:rate-confirmation",
    status: "locked",
    negativeDocClass: "shipping-documents",
    drafts: [],
    note: "REAL CRC Logistics rate confirmation ('Contract and Manifest … 57704 … LOAD # … $900.00 TOTAL PAY $900.00 PAYMENT TERMS ACH 10 business days'), attachment 2 of 'Documents for Load #57704'. free-text read the agreed RATE as a $900 payment for load 57704 — the exact ref + amount of the invoice. 'total pay' / 'payment terms' / 'contract and manifest' are rate-con vocabulary. ZERO drafts is correct.",
  },
];
