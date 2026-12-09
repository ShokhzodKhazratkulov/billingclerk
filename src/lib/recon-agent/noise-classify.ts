/**
 * Reconciliation agent (PR #223) — the PURE remittance-intent / noise classifier. No I/O,
 * no db, no server imports: this is deterministic string logic shared by BOTH the Gmail
 * Gmail message intake (decides whether a zero-yield email cards vs logs) AND the nightly
 * self-cleanup sweep (run.ts — re-classifies already-open needs-review cards over their
 * stored from/subject metadata). Extracting it here keeps run.ts from importing the heavy
 * mailparser/documents graph the intake module pulls in, and avoids an import cycle.
 *
 * The OWNER problem this encodes (first live sweep = 58 needs-review cards, most pure
 * ops/marketing noise): a KNOWN-PAYER DOMAIN alone must NOT card. A zero-yield email is
 * only worth a human's time when it shows PAYMENT INTENT. The regexes below are the single
 * source of that judgment; the live Gmail path adds body + attachment signals on top.
 *
 * PR-5 adds the NEGATIVE-DOCUMENT FAMILY (classifyNegativeDocument): the mirror image of
 * payment intent — a headline-anchored classifier for documents from which NO inbound money
 * can be extracted (declines, void/cancellation confirmations, chargebacks/reversals, quotes/
 * rate-cons, payment-failures). isDeclineNoticeBlob is now a thin member of it. Search
 * "NEGATIVE-DOCUMENT FAMILY" below for the headline-anchoring law that keeps it recall-safe.
 */

/**
 * REMITTANCE-INTENT vocabulary — the GENERAL positive signal, tuned from the adapters'
 * real payer vocabulary (syngin-vendpymt "VENDPYMT", cox-csv/html-voucher "remittance"/
 * "payment"/"amount paid", TriumphPay-style ACH vouchers) PLUS the payer verbs that
 * announce money actually moved. Intent-shaped (a payment HAPPENING), not merely
 * money-adjacent — a load offer or an ops status update carries none of these.
 */
export const PAYMENT_INTENT_RE =
  /\b(remittance|remit|remitted|vendpymt|superpaid|superpay|pay\s?stub|paystub|proof\s+of\s+payment|settlement\s+statement|direct\s+deposit|\bACH\b|\bEFT\b|wire\s+transfer|payment\s+(?:advice|confirmation|notification|received|made|processed|issued|sent|remitted)|(?:payment|invoice)\s+has\s+been\s+paid|has\s+been\s+paid|(?:we(?:'ve| have)?\s+)?(?<!get\s)(?:paid|remitted)\b|voucher|disburse\w*|payout|check\s*#?\s*\d)/i;

/**
 * The BROADER payment vocabulary for the TIER-2 branch ONLY (an unknown
 * sender collected when a payment word co-occurs with a $-amount). It matches BARE
 * payment/paid/settlement/invoice — deliberately looser than PAYMENT_INTENT_RE — because
 * tier-2 ALREADY requires a co-occurring $-amount AND has passed the bulk-mail kill switch
 * (isBulkMail), so the extra $-co-signal + kill switch carry the precision. The tight
 * PAYMENT_INTENT_RE narrows `payment` to `payment <advice|sent|…>` (no intervening word),
 * which DROPS real free-text prose remittances — the free-text adapter's own documented
 * shape "Payment WAS sent … for order #X … $1,200.00" (Anew/Sherpa/TurnTime, all UNKNOWN
 * tier-2 senders) is fully parseable yet fails the tight regex because `was` sits between
 * `payment` and `sent`. Using this broader regex for the tier-2 admission gate (which runs
 * BEFORE parse) stops those payments being classified as noise and dropped. PAYMENT_INTENT_RE
 * is reserved for the tier-1 zero-yield CARD decision, where no $-amount co-signal is
 * required and a tighter intent test avoids junk cards from known-payer ops mail.
 */
export const PAYMENT_WORD_RE =
  /\b(remittance|remit|remitted|payment|paid|voucher|\bACH\b|\bEFT\b|settlement|invoice|reconcil\w*|payout|disburse\w*|vendpymt|superpay|superpaid|paystub|pay\s?stub|proof\s+of\s+payment|direct\s+deposit|wire\s+transfer)\b/i;

/** A dollar amount anywhere in the text (a tier-2 co-signal; never sufficient alone). */
export const DOLLAR_AMOUNT_RE = /\$\s?\d[\d,]*(?:\.\d{2})?/;

/**
 * A $-amount token (precision-v2 CARD-BAR co-signal). Distinct exported name from
 * DOLLAR_AMOUNT_RE (which is the tier-2 admission co-signal) so the STRONG-signal card
 * bar (body payment-word AND a $-amount) reads self-documentingly. Same
 * shape — a "$" then digits with optional thousands/cents. Never sufficient alone; it is
 * ANDed with PAYMENT_WORD_RE in the decoded body to admit a zero-yield card. */
export const AMOUNT_RE = /\$\s*\d[\d,]*(?:\.\d{2})?/;

/**
 * PURCHASE-RECEIPT direction guard (precision-v2). An email that says WE completed a
 * PURCHASE ("your purchase is complete(d)", "thank you for completing your purchase") is
 * money going OUT — a receipt for something the org BOUGHT, never a broker remittance
 * coming IN. It is intent-WORDED ("payment confirmed") yet must be NOISE for receivables,
 * exactly like the bank-alert guard. Matched on subject OR body. Fixture: the Ritchie Bros
 * "Payment confirmed - Your purchase is completed" .eml in the live corpus. */
export const PURCHASE_RECEIPT_RE =
  /\byour\s+purchase\s+is\s+complet(?:e|ed)\b|\b(?:thank\s+you\s+for\s+)?complet(?:e|ing)\s+your\s+purchase\b|\bpurchase\s+(?:receipt|confirmation)\b/i;

/**
 * NEGATIVE-OUTCOME guard (decline-notice class, prod 2026-07-11). An email announcing a
 * DECLINED/REJECTED request is the OPPOSITE of a payment — no money moved — yet it names a
 * load id, a payment word, and a $-amount, so every positive-signal net admits it and the
 * free-text extractor can fabricate an evidence row from it. Live case: a Super-Dispatch
 * "Your request for Load 5682436 was declined … Requested Payment $550" notice became an
 * "Unknown Payer $550" evidence row and an amount-only AI suggestion.
 *
 * SCOPE (skeptic-caught, same review): the veto anchors on the SUBJECT/headline — a decline
 * NOTICE announces itself there ("Your request … was declined"), while a real BATCH
 * remittance (which routinely lists a cancelled/declined sibling load among paid ones)
 * never does. A whole-body veto silently dropped exactly those batch payments, violating
 * COLLECTION-FIRST — so the regex is applied to the subject/first line (isDeclineNoticeBlob,
 * relevanceOf) plus per-LINE inside the free-text adapter, never to a whole multi-line body.
 * "cancelled" is deliberately NOT in the verb list (routine in real settlement line-items);
 * the forward form requires a linking verb ("was/has been declined") so prose like "we
 * declined their counteroffer last year but this payment is for…" cannot trip it.
 */
export const NEGATIVE_OUTCOME_RE =
  /\b(?:request|payment|bid|offer|invoice)\b[^.\n]{0,60}?\b(?:was|has\s+been|is|got|were)\s+(?:declined|denied|rejected|not\s+approved|unsuccessful)\b|\b(?:request|payment|bid|offer|invoice)\s+(?:declined|denied|rejected)\b|\b(?:declined|denied|rejected)\b[^.\n]{0,20}?\b(?:request|payment|bid|offer)\b/i;

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * NEGATIVE-DOCUMENT FAMILY (PR-5, prod 2026-07-11). The decline-notice guard above was ONE
 * hand-written regex; the next negative variant bites in a new costume (a void confirmation, a
 * chargeback notice, a rate-confirmation, a payment-FAILURE) — each names a load id + a payment
 * word + a $-amount, so every positive-signal net admits it and the free-text extractor / LLM
 * fallback fabricate an evidence row from a document where NO money moved (or money is going the
 * WRONG WAY). This family generalises the single decline guard into a maintained classifier with
 * one entry point (classifyNegativeDocument) and a labeled golden corpus (golden/negative-doc:*).
 *
 * THE LAW here is HEADLINE ANCHORING (learned the hard way — the first whole-body decline veto
 * silently dropped real batch remittances). A negative NOTICE announces itself in the subject/
 * headline ("Payment #4471 was voided", "Chargeback initiated on invoice 5099", "Quote #123 for
 * $1,600"). A real BATCH remittance NEVER does — it may LIST a voided/cancelled/reversed sibling
 * line mid-body among paid ones, but its subject is "Remittance Advice". So every classifier
 * below is applied to the HEADLINE (poller's "Subject: …" line, else the first non-empty line),
 * NEVER a whole multi-line body. This is what lets "cancelled"/"voided"/"reversed" be veto verbs
 * safely: a headline "your payment was cancelled" is a void confirmation; a body line "Load
 * #100455 was cancelled" among paid siblings is untouched (the free-text adapter also skips
 * NEGATIVE_OUTCOME_RE-matching LINES individually, and "cancelled" is deliberately absent from
 * that per-LINE verb set — see the note on NEGATIVE_OUTCOME_RE above).
 *
 * Positive tokens ("Direct deposit", "your quote was accepted", "reversal of earlier shortpay")
 * routinely appear INSIDE these documents, so intent-conditioned vetoes fail — only headline
 * anchoring is safe. The adversarial POSITIVE golden fixtures (a remittance listing a voided
 * sibling; a subject "reversal of earlier shortpay" whose body is a real payment table; a
 * paid-notice mentioning "your quote was accepted"; the skeptic kill-list) pin that the veto
 * does NOT fire on them.
 *
 * SECOND LAW (adversarial-review rework, same day): SHAPE, not TOKEN. The first cut of these
 * regexes tested token PRESENCE ("nsf", "chargeback", "your quote") and a measured skeptic run
 * showed 17/26 realistic REMITTANCE headlines vetoing ("Payment confirmation — NSF fee
 * deducted", "Weekly remittance — 1 chargeback netted out", "Your quote is now paid in full").
 * Every arm below therefore requires the negative outcome as the headline's PRIMARY PREDICATE
 * (the linking-verb discipline NEGATIVE_OUTCOME_RE already uses) — never a bare noun. And a
 * POSITIVE-SETTLEMENT override (POSITIVE_SETTLEMENT_RE, checked FIRST) returns null for any
 * headline that announces money actually moving ("paid", "payment sent/processed/issued",
 * "remittance advice", "funded", "netted"), regardless of negative tokens riding along.
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 */

/**
 * POSITIVE-SETTLEMENT headline override (PR-5 rework — checked FIRST in
 * classifyNegativeDocument). A headline that announces a COMPLETED settlement is a payment
 * document no matter which negative tokens ride along ("Quote 4412 accepted — payment sent
 * $1,600", "Remittance — insufficient funds issue resolved, paid $900", "Weekly remittance —
 * 1 chargeback netted out"). Keyed on settlement VERBS/outcomes — never the bare noun
 * "payment" (a decline headline "Payment request rejected …" carries the noun but no
 * settlement verb, so it still classifies negative; so does "Payment #4471 has been voided" —
 * "voided" is not a settlement verb). HEADLINE-only, like every family member.
 */
export const POSITIVE_SETTLEMENT_RE =
  /\bpaid\b|\bpayment\s+(?:was\s+|has\s+been\s+)?(?:sent|processed|issued|reissued|completed|made|received)\b|\bremittance\s+advice\b|\bfunded\b|\bsettled\b|\bdeposited\b|\bnetted\b|\bnow\s+cleared\b/i;

/**
 * VOID / CANCELLATION CONFIRMATION headline (class "void-cancellation"). A notice that a
 * payment that WAS issued has now been VOIDED / CANCELLED / REVERSED — the money was clawed
 * back, so it is the OPPOSITE of a remittance. SHAPE-anchored: a payment noun with a LINKING
 * VERB ("Payment #4471 was/has been voided"), or the "cancellation/reversal OF payment" form.
 * The bare "voided <payment-noun>" arm was REMOVED (skeptic kill: "ACH payment — replaces the
 * voided check from last week" is a REISSUE, real money). "cancelled" is a veto verb HERE ONLY
 * because this is headline-anchored (a subject line); it is NOT added to the per-LINE
 * NEGATIVE_OUTCOME_RE (batch-sibling law).
 */
export const VOID_CANCEL_RE =
  /\b(?:payment|check|cheque|ach|eft|transfer|deposit|remittance|invoice)\b[^.\n]{0,40}?\b(?:was|were|has\s+been|have\s+been|is|are|been|now)\s+(?:voided|cancell?ed|reversed|rescinded|revoked|recalled)\b|\b(?:void(?:ed|ing)?|cancell?ation|reversal|recall)\s+of\s+(?:payment|check|cheque|ach|eft|transfer|deposit|remittance)\b/i;

/**
 * CHARGEBACK / REVERSAL / FUNDS-RECALL headline (class "chargeback-reversal"). A bank/processor
 * notice that funds were pulled back after settling. SHAPE-anchored (skeptic kills: bare "nsf"
 * hit "Payment confirmation — NSF fee deducted"; bare "chargeback" hit "Weekly remittance —
 * 1 chargeback netted out"; bare "ach return" hit "ACH return resolved — payment reissued"):
 * a chargeback must be initiated/filed/received as the predicate; a return/recall needs a
 * payment noun + LINKING VERB, or the explicit "returned (payment) for NSF / insufficient
 * funds" outcome clause. Bare "nsf" / "returned item" / "non-sufficient funds" arms REMOVED.
 */
export const CHARGEBACK_RE =
  /\bcharge\s?back\b[^.\n]{0,30}?\b(?:initiated|filed|received|opened|issued|processed)\b|\b(?:initiated|filed|received|opened)\s+(?:a\s+)?charge\s?back\b|\b(?:payment|deposit|transfer|check|ach)\b[^.\n]{0,40}?\b(?:was|were|has\s+been|have\s+been|is|got)\s+(?:returned|recalled|charged\s+back)\b|\breturned\s+payment\b[^.\n]{0,30}?\b(?:nsf|non[-\s]?sufficient|insufficient)\b|\bpayment\s+returned\s+for\s+(?:nsf|insufficient\s+funds)\b|\breturned\s+for\s+(?:nsf|insufficient\s+funds)\b|\bfunds?\s+(?:were|was|have\s+been|has\s+been)\s+(?:recalled|withdrawn|reversed)\b/i;

/**
 * QUOTE / ESTIMATE / RATE-CONFIRMATION headline (class "quote-estimate"). A document announcing
 * a QUOTE / ESTIMATE / RATE CONFIRMATION for a haul — a PRICE OFFER, not a payment
 * (RATE CONS ARE NOT REMITTANCES). Complements PR-4's per-LINE free-text offer veto at the
 * BLOB level; the veto's real job is stopping the LLM fallback from fabricating a remittance
 * out of "Quote #123 for $1,600". SHAPE-anchored, two arms ONLY (the "your/new/updated quote"
 * token arm was DROPPED — skeptic kill: "Your quote is now paid in full" is a payment):
 *   A. the headline STARTS with the quote noun AND announces a specific document (an explicit
 *      id marker within 30 chars: "#N", "No. N", "number N", "for order/load/invoice", or
 *      "order/load/invoice N") — "Quote #123 for $1,600", "Rate confirmation for order
 *      17588090";
 *   B. the "quote/estimate #N for $X" shape anywhere in the headline.
 * A bare leading "Quote: $1,600" (no document id) deliberately does NOT veto —
 * collection-first: a ref-less blob can't produce matchable evidence anyway. The
 * POSITIVE_SETTLEMENT override (checked first) protects "accepted — payment sent" hybrids even
 * when arm A's shape matches ("Estimate paid in full, order #123, $500").
 */
export const QUOTE_ESTIMATE_RE =
  /^\s*(?:your\s+|new\s+|updated\s+)?(?:rate\s+confirmation|rate\s+con|ratecon|rate\s+quote|price\s+quote|freight\s+quote|quote|estimate)\b[^\n]{0,30}?(?:#\s*\d|\bno\.?\s*\d|\bnumber\s+\d|\bfor\s+(?:order|load|invoice)\b|\b(?:order|load|invoice)\s*#?\s*\d)|\b(?:quote|estimate)\s*#?\s*\d[\d-]*\s+for\s+\$\s*\d/i;

/**
 * PAYMENT-FAILURE headline (class "payment-failure"). A notice that a payment attempt FAILED /
 * could not be processed — no money moved. Distinct from a DECLINE (a request denied before
 * payment) and a CHARGEBACK (money clawed back after): this is the transaction itself failing
 * to complete. SHAPE-anchored: "payment" must sit inside the failure predicate. Bare
 * "insufficient funds" was REMOVED (skeptic kill: "Remittance — insufficient funds issue
 * resolved, paid $900" is a payment); it survives only inside an explicit payment-outcome
 * clause ("payment declined/returned for insufficient funds").
 */
export const PAYMENT_FAILURE_RE =
  /\bpayment\s+(?:has\s+|had\s+)?failed\b|\bpayment\s+failure\b|\bfailed\s+payment\b|\bpayment\b[^.\n]{0,30}?\b(?:could|can)\s?not\s+be\s+(?:processed|completed)\b|\b(?:could|can)\s?not\s+(?:process|complete)\s+(?:your\s+|the\s+)?payment\b|\bunable\s+to\s+process\s+(?:your\s+|the\s+)?payment\b|\bpayment\s+was\s+(?:not\s+(?:processed|completed|successful)|unsuccessful)\b|\bpayment\s+(?:was\s+)?(?:declined|returned)\s+(?:due\s+to|for)\s+insufficient\s+funds\b/i;

/**
 * LOAD-OFFER headline (class "load-offer", billing audit 2026-09-10). A broker asking a carrier to
 * HAUL a load names an order id and a rate — the exact shape of a payment claim — but no money has
 * moved. Measured on the full jkxlogistics mailbox (17,041 messages): 124 subjects match
 * ("Load offer from <broker>: #…", "New Load Available", ACERTUS "HELP WITH LOAD 16671327 …",
 * "NEED TRANSPORT … PAYING $450 ON ORDER 17541017"), none of them a payment. Before this class the
 * free-text adapter read four of them as payments; after the adapter fix they would have fallen
 * through to the LLM fallback instead (gatekeep panel) — a headline this plain must skip both.
 * Bare "need help" is deliberately NOT an offer: "RE: Need help - remittance for invoice 12345
 * attached" is a payer writing about money (re-verify panel); only "need transport" matches.
 */
export const LOAD_OFFER_RE =
  /^\s*(?:(?:re|fw|fwd):\s*)*(?:help\s+with\s+load\b|need\s+transport\b|(?:new\s+)?(?:load|order)\s+(?:offer|available)\b)|\bpaying\s+\$\s*\d[\d,]*(?:\.\d{2})?\s+(?:on|for)\s+(?:order|load)\b/i;

/**
 * SHIPPING-DOCUMENTS headline (class "shipping-documents", same audit). Paperwork FOR a load —
 * "Documents for Load #57704" (a broker's rate confirmation + manifest), Manheim "Sale Documents"
 * (an auction invoice addressed to a buyer), a "Contract and Manifest" rate-con page — prints the
 * load number next to the agreed rate. 18 subjects in the mailbox, none a payment.
 */
export const SHIPPING_DOCUMENTS_RE =
  /^\s*(?:(?:re|fw|fwd):\s*)*(?:\d+\s+)?(?:documents?\s+for\s+load\b|sale\s+documents\b|contract\s+and\s+manifest\b)|\bsale\s+documents\s+from\b/i;

/**
 * The NEGATIVE-DOCUMENT class union. `null` = not a negative document (positive/ambiguous — the
 * pipeline proceeds normally). Each non-null value maps 1:1 to a golden category "negative-doc:*".
 */
export type NegativeDocClass =
  | "purchase-receipt"
  | "decline"
  | "void-cancellation"
  | "chargeback-reversal"
  | "quote-estimate"
  | "payment-failure"
  | "load-offer"
  | "shipping-documents";

/** The classifier verdict: whether the blob's HEADLINE announces a negative document, and which
 *  class (for the reason string + the golden category). Pure; total. */
export interface NegativeDocVerdict {
  negative: boolean;
  class: NegativeDocClass | null;
}

/** Extract the HEADLINE the negative-doc classifiers judge: the poller prefixes
 *  "Subject: <subject>" onto its blob, so that line wins when present; otherwise the blob's
 *  first non-empty line (the manual-paste path). Body lines are deliberately NOT considered —
 *  a batch remittance's voided/cancelled/reversed sibling line must never veto its paid
 *  siblings. Pure; total. */
function headlineOf(blob: string): string {
  const subjectLine = /^subject:\s*(.+)$/im.exec(blob);
  return subjectLine
    ? subjectLine[1]
    : (blob.split(/\r?\n/).find((l) => l.trim() !== "") ?? "");
}

/**
 * Classify an intake BLOB as a NEGATIVE DOCUMENT — the single entry point the LLM-fallback gate
 * (intake.ts), the free-text adapter, and the poller's post-archive extraction gate use to
 * REFUSE a document from which no inbound money can be extracted. HEADLINE-anchored (see the
 * family header): only the subject/first line is judged, so a real batch remittance that merely
 * lists a voided/cancelled/reversed sibling mid-body still parses its paid siblings.
 *
 * ORDER: outbound purchase receipts run before the positive-settlement override because their
 * subjects often say "payment confirmed" even though the organization paid someone else. Then
 * the POSITIVE-SETTLEMENT override protects genuine inbound settlements. Remaining precedence is
 * completed settlement ("Quote 4412 accepted — payment sent $1,600") is null regardless of
 * negative tokens; the negative classes never even run. Then class precedence is deterministic
 * (decline → void → chargeback → payment-failure → quote); the classes are near-disjoint on a
 * real headline, and precedence only decides the reason string when two co-match. Pure; total.
 */
export function classifyNegativeDocument(blob: string | null | undefined): NegativeDocVerdict {
  if (typeof blob !== "string" || blob.trim() === "") return { negative: false, class: null };
  const head = headlineOf(blob);
  if (PURCHASE_RECEIPT_RE.test(head)) return { negative: true, class: "purchase-receipt" };
  // POSITIVE-SETTLEMENT override (the skeptic-class fix): money that MOVED wins outright.
  if (POSITIVE_SETTLEMENT_RE.test(head)) return { negative: false, class: null };
  if (NEGATIVE_OUTCOME_RE.test(head)) return { negative: true, class: "decline" };
  if (VOID_CANCEL_RE.test(head)) return { negative: true, class: "void-cancellation" };
  if (CHARGEBACK_RE.test(head)) return { negative: true, class: "chargeback-reversal" };
  if (PAYMENT_FAILURE_RE.test(head)) return { negative: true, class: "payment-failure" };
  if (QUOTE_ESTIMATE_RE.test(head)) return { negative: true, class: "quote-estimate" };
  if (LOAD_OFFER_RE.test(head)) return { negative: true, class: "load-offer" };
  if (SHIPPING_DOCUMENTS_RE.test(head)) return { negative: true, class: "shipping-documents" };
  return { negative: false, class: null };
}

/**
 * Is this intake BLOB a decline NOTICE? Now a THIN MEMBER of classifyNegativeDocument (the
 * decline class) — kept as a named export because Gmail intake / manual intake / free-text import it and
 * the decline class is the original, most-common shape. Judged on the HEADLINE only (see
 * classifyNegativeDocument). Body lines are deliberately NOT scanned — a batch remittance's
 * cancelled sibling line must never veto its paid siblings (the free-text adapter additionally
 * skips negative-matching LINES individually). Pure; total.
 */
export function isDeclineNoticeBlob(blob: string | null | undefined): boolean {
  return classifyNegativeDocument(blob).class === "decline";
}

/**
 * Is this intake BLOB ANY negative document (decline / void / chargeback / payment-failure /
 * quote)? The blob-level veto the LLM-fallback gate (intake.ts) and the free-text adapter apply
 * to refuse a zero-inbound-money document. HEADLINE-anchored, exactly like isDeclineNoticeBlob.
 * Pure; total.
 */
export function isNegativeDocumentBlob(blob: string | null | undefined): boolean {
  return classifyNegativeDocument(blob).negative;
}

/**
 * PAYER-SPECIFIC recurring noise — the FALLBACK blacklist (secondary to the general
 * intent-negative signal). The exact ops/marketing shapes prod surfaced from KNOWN payer
 * domains with no payment intent: OTP codes, load offers/recommended loads, dispatch/
 * assignment/transport confirmations, status updates, transport-on-hold, autoresponders.
 */
export const NOISE_SUBJECT_RE =
  /\b(authentication\s+code|verification\s+code|one[-\s]?time\s+(?:code|passcode)|your\s+(?:otp|code)|order\s+available|available\s+from|recommended\s+loads?|load\s+available|dispatch\s+confirmation|assignment\s+confirmation|transport\s+(?:status|dispatch|on\s+hold|confirmation)|status\s+update|please\s+update\s+status|update\s+driver|update\s+needed|automatic\s+reply|out\s+of\s+office|on\s+hold\s*\/?\s*cancel\w*|order\s+notification|transport\s+offer|offer\s+update|load\s+offers?|load\s+request|rate\s+quote|carrier\s+request|sign[-\s]?in|loadboard|your\s+invoice\s+is\s+ready|shipment\s+available|confirm\s+eta|load\s+assigned|e[-\s]?signature\s+acceptance|scheduled\s+system\s+maintenance|load\s+opportunities|need\s+moved|load\s+bid|documentation\s*-\s*order|vehicle\s+assignment)\b/i;

/**
 * BANK-ALERT senders — our OWN bank's outbound notifications (Zelle sent, transfer
 * complete, balance alerts). They are intent-WORDED ("payment … has been sent") but are
 * definitionally the org's money going OUT, never a broker remittance coming in — so they
 * are noise for the reconciliation inbox REGARDLESS of payment tokens. Matched on the
 * sender's subdomain shape (ealerts.bankofamerica.com, onlinebanking.<bank>.com, …).
 */
export const BANK_ALERT_SENDER_RE = /(^|\.)(e?alerts?|onlinebanking|notifications?|notify)\./i;

/** TIER-2 bulk/marketing sender-subdomain shapes (e.<x>, email-<x>, newsletter/promo…). */
export const MARKETING_SENDER_RE =
  /(^|\.)(e|email|mail|mailer|newsletter|news|promo|promotions?|marketing|mktg|deals?|offers?)\b|(^|\.)(e|email)-/i;

/** TIER-2 bulk/marketing promo TOKENS (sale, % off, deal, coupon, alert, new product…). */
export const PROMO_TOKEN_RE =
  /\b(sale|% ?off|\d+%\s*off|deal|deals|coupon|clearance|alert|new\s+product|don't\s+sweat|save\s+(?:big|now|up\s+to)|limited\s+time|shop\s+now|unsubscribe)\b/i;

/**
 * TriumphPay "Invoice Status at a Glance" daily digest classifier (precision-v2, pure).
 *
 * The digest is a DAILY AGGREGATE, not line evidence — its body carries a "*$X* paid over
 * *N* invoices" line (the `*` are the plain-text render of the HTML bold; tolerated). It
 * must NEVER produce a PaymentEvidence row (a grand-total anchor is the classic false-match
 * trap — roadmap L / grand-total-anchor). Instead:
 *   - $0.00 paid  → pure NOISE (skip; nothing happened yesterday).
 *   - >$0 paid    → ONE needs-review card carrying the parsed summary so a human checks the
 *                   TriumphPay portal for the actual line details.
 * Returns the parsed { paidDollars, invoiceCount } when the digest line is present, else
 * null (this email is not a recognizable digest). paidDollars is a DISPLAY string only —
 * it is NEVER turned into cents for a match (no evidence row is created for a digest). */
export function parseTriumphPayDigest(
  text: string | null | undefined
): { paidDollars: string; invoiceCount: number } | null {
  if (typeof text !== "string" || text === "") return null;
  // "$376.00 paid over 1 invoice(s)" — `*` emphasis and extra whitespace tolerated. The
  // amount is captured as its literal display token (with commas), the count as an integer.
  const m =
    /\*?\$\s*([\d,]+(?:\.\d{2})?)\*?\s*paid\s+over\s+\*?\s*(\d+)\s*\*?\s*invoices?/i.exec(text);
  if (!m) return null;
  const count = Number.parseInt(m[2], 10);
  return { paidDollars: m[1], invoiceCount: Number.isFinite(count) ? count : 0 };
}

/** Is a parsed TriumphPay digest a >$0 "paid" digest (worth ONE needs-review card)? A
 *  $0.00 digest is pure noise. Compares the parsed display token numerically (strip commas)
 *  WITHOUT going through money.ts — this is a noise/card gate, not a settlement value, and
 *  no cents are ever stored from a digest. */
export function triumphPayDigestHasPayment(
  digest: { paidDollars: string } | null
): boolean {
  if (!digest) return false;
  const n = Number.parseFloat(digest.paidDollars.replace(/,/g, ""));
  return Number.isFinite(n) && n > 0;
}

/** The sender domain (lowercased, trailing ">"/space stripped) from a raw From address. */
export function domainOfAddress(from: string | null | undefined): string {
  const raw = from ?? "";
  const at = raw.lastIndexOf("@");
  return at >= 0 ? raw.slice(at + 1).toLowerCase().replace(/[>\s]+$/, "") : "";
}

/**
 * Re-classify a STORED needs-review card's metadata (its persisted `from` + `subject`) as
 * noise vs still-worth-review — for the nightly self-cleanup sweep (run.ts). A card holds
 * only from/subject (no body, no attachments), so this is a SUBJECT-ONLY re-run of the
 * intent gate:
 *   - NOT noise when the subject carries payment intent (leave the card untouched).
 *   - noise when the subject shows NO payment intent AND matches a recurring payer-noise
 *     subject (NOISE_SUBJECT_RE), a marketing sender subdomain, or a promo subject token.
 * PURE; conservative — when in doubt (intent present, or an unrecognized shape) KEEP the
 * card. The sweep re-cards nothing, so an over-keep is always safe.
 */
export function isStoredCardNoise(meta: {
  from?: string | null;
  subject?: string | null;
  tier?: number | string | null;
}): boolean {
  const subject = meta.subject ?? "";
  const domain = domainOfAddress(meta.from);
  // Bank alerts are checked BEFORE intent: "Zelle payment … has been sent" is intent-worded
  // but is our own outbound money notice, never inbound broker evidence.
  if (domain && BANK_ALERT_SENDER_RE.test(domain)) return true;
  // Purchase-receipt direction guard: a "your purchase is completed" subject is OUTBOUND
  // money (a receipt for something we bought), never inbound broker evidence — noise even
  // though it is payment-worded. Checked BEFORE the intent keep so it wins (like bank).
  if (PURCHASE_RECEIPT_RE.test(subject)) return true;
  if (PAYMENT_INTENT_RE.test(subject)) return false; // intent present → keep the card
  if (NOISE_SUBJECT_RE.test(subject)) return true; // recurring payer ops/noise subject
  if (domain && MARKETING_SENDER_RE.test(domain)) return true; // marketing sender
  if (PROMO_TOKEN_RE.test(subject)) return true; // promo subject token
  // TIER-2 (unknown sender) admission requires payment word + $-amount in subject OR BODY;
  // the card stores only the subject. A tier-2 card whose SUBJECT carries not even the
  // broad payment vocabulary earned its admission from body text that then parsed to
  // NOTHING — prod showed these are load offers / order notifications with prices in the
  // body ("New Order Notification" ×11). Expire them; the raw email Document persists on
  // the card, and a genuinely parseable body-prose remittance never reaches zero-yield.
  if (Number(meta.tier) === 2 && !PAYMENT_WORD_RE.test(subject)) return true;
  return false;
}
