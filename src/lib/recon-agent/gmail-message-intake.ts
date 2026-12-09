/**
 * Connected Gmail message intake. Gmail API push/history processing supplies one raw message;
 * this module filters it for incoming-payment relevance, reads its body and attachments, and
 * feeds source-derived facts into the existing deterministic payment-matching pipeline.
 *
 * SERVER-ONLY (C-8): mailparser/db/with-org/intake. Never importable from a
 * "use client" file — it transitively pulls in `dns`/`net`/`tls`/`fs`.
 *
 * COLLECTION-FIRST INVARIANT: every email that passes the relevance net must end up visible
 * in Payment matching. Intake seeds
 * cards for every extracted line; an email whose blobs extract NOTHING still surfaces as
 * an explicit `recon_needs_review` card referencing the persisted raw email Document. A
 * pure-noise email (neither tier) is skipped — but still gets ONE structured log line so
 * it is never invisible even in logs. Zero silent drops.
 *
 * Delivery and retry ownership stay in the Gmail API ledger. This module handles exactly one
 * accepted message and never advances provider history itself.
 */
import "server-only";
import { simpleParser, type ParsedMail, type Attachment } from "mailparser";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { intakeEvidence } from "@/lib/recon-agent/intake";
import { isReconAgentEnabled, agentIntakeEmail } from "@/lib/recon-agent/agent-intake";
import { AMOUNT_UNVERIFIED_KEY } from "@/lib/recon-agent/intake-drafts";
import {
  RECON_AI_TIME_BUDGET_MS,
  type ReconAiTimeBudget,
} from "@/lib/recon-agent/document-media";
import {
  readGmailDocumentCandidates,
  type GmailDocumentCandidate,
} from "@/lib/recon-agent/gmail-document-read";
import type { OpenRouterProvenance } from "@/lib/ai/openrouter";
import { isXlsxAttachment, xlsxToText } from "@/lib/recon-agent/xlsx-text";
import { readPdfText } from "@/lib/verification/read-pdf-text";
import { uploadDocumentBytes, createDocumentRow } from "@/lib/documents";
import { sha256Hex } from "@/lib/content-hash";
import { recordConnectedGmailDocument } from "@/lib/gmail/document-source";
/** The pure remittance-intent / noise classifier (shared with run.ts's self-cleanup
 *  sweep — see noise-classify.ts for the tuned vocabulary + rationale). Gmail intake layers
 *  live-email signals (body text + attachment shape) on top of these subject/sender ones. */
import {
  PAYMENT_INTENT_RE,
  PAYMENT_WORD_RE,
  DOLLAR_AMOUNT_RE,
  AMOUNT_RE,
  NOISE_SUBJECT_RE,
  MARKETING_SENDER_RE,
  PROMO_TOKEN_RE,
  BANK_ALERT_SENDER_RE,
  PURCHASE_RECEIPT_RE,
  classifyNegativeDocument,
  parseTriumphPayDigest,
  triumphPayDigestHasPayment,
  isStoredCardNoise,
} from "@/lib/recon-agent/noise-classify";
import { isNoiseSender } from "@/lib/recon-agent/config";
import { stripQuotedReply } from "@/lib/recon-agent/quoted-reply";
import {
  hasAttachmentShape,
  hasCsvAttachment,
  hasRemitNamedPdf,
} from "@/lib/recon-agent/attachment-shape";
import { surfaceNeedsReview } from "@/lib/recon-agent/gmail-review-surface";
// PR-7 PURE provenance verdicts — the DMARC/DKIM-alignment email-auth verdict and the
// deterministic prompt-injection pre-scan. Both live in their own modules (this orchestrator is over
// the 600-LOC ceiling); the orchestrator only makes THIN calls and threads the result as a rawExtract
// stamp so the match-time provenance guards (run.ts) cap a spoofed/injection-laden email.
import { computeEmailAuthVerdict, type EmailAuthVerdict } from "@/lib/recon-agent/email-auth";
import { scanForInjection, buildGmailIntakeScanText } from "@/lib/recon-agent/injection-scan";
import {
  decodeTextAttachment,
  htmlToPlainText,
  isOcrWorthyImage,
  isTextishAttachment,
  MIN_OCR_IMAGE_BYTES,
  readAuthResults,
} from "@/lib/recon-agent/gmail-message-parsing";

// Re-export the pure classifier for source-rejudgment callers.
export { isStoredCardNoise };
export { htmlToPlainText, isOcrWorthyImage, readAuthResults };

/**
 * TIER-1 known-payer sender domains, derived from the payers the deterministic adapters
 * actually handle (cox-csv → Manheim/Cox/Ready; syngin-vendpymt → Syngin; html-voucher →
 * CarsArrive/Acertus/ACV/Montway/Carpool; TriumphPay-style vouchers). A tier-1 email is
 * ALWAYS collected. Extendable per-tenant via RECON_GMAIL_ALLOWLIST (comma-separated
 * domains, appended). Domains are matched as a SUFFIX of the sender's domain so
 * "pay.manheim.com" matches "manheim.com".
 */
const DEFAULT_ALLOWLIST_DOMAINS = [
  "manheim.com",
  "coxautoinc.com",
  "cox.com",
  "ready.com",
  "readyauto.com",
  "syngin.com",
  "carsarrive.com",
  "acertusdelivers.com",
  "acertus.com",
  "acvauctions.com",
  "montway.com",
  "carpool.com",
  "triumphpay.com",
] as const;

/** The two-tier relevance verdict for one email. `skip` means pure noise (neither tier);
 *  it is logged and the durable API delivery settles as skipped.
 *
 *  cardOnZeroYield (PR #223 — the REMITTANCE-INTENT GATE): a COLLECTED email (tier 1 or 2)
 *  ALWAYS has parse attempted; if parse extracts real lines it ALWAYS yields evidence
 *  regardless of subject. This flag ONLY decides the ZERO-YIELD path: true → the email
 *  showed payment intent, so a zero-yield parse surfaces a needs-review card for a human;
 *  false → the email is a known-payer ops/noise message (no payment intent), so a
 *  zero-yield parse is LOGGED, not carded. Known-payer-domain ALONE no longer cards. */
export type Relevance =
  | { tier: 1; reason: string; cardOnZeroYield: boolean }
  | { tier: 2; reason: string; cardOnZeroYield: boolean }
  | { tier: "skip"; reason: string };

/** One connected Gmail message's terminal intake outcome. */
export interface GmailMessageIntakeOutcome {
  tier: 1 | 2 | "skip";
  /** intakeEvidence rows produced across all blobs (0 → a needs-review card was made). */
  parsed: number;
  /** true when this email extracted ZERO evidence and a needs-review card was created. */
  needsReview: boolean;
  /** true when a COLLECTED email zero-yielded but the card-bar was too WEAK to card
   *  (precision-v2 — logged, not carded). Feeds the sweep's skippedWeakIntent counter. */
  weakIntent?: boolean;
}

export interface ConnectedGmailSource {
  connectionId: string;
  messageId: string;
  threadId: string;
}

/** The allowlist for this run: defaults + RECON_GMAIL_ALLOWLIST (comma-separated),
 *  lowercased + de-duped. Exported for the relevance test. */
export function buildAllowlist(): Set<string> {
  const extra = (process.env.RECON_GMAIL_ALLOWLIST ?? "")
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter((d) => d.length > 0);
  return new Set<string>([...DEFAULT_ALLOWLIST_DOMAINS, ...extra]);
}

/** The sender domain (lowercased) from a parsed From header, or "" when absent. NOTE:
 *  the From header is SPOOFABLE — this is a routing hint, not an authentication claim.
 *  Auth (dkim/spf) is read separately from Authentication-Results and RECORDED on the
 *  collected item; we NEVER silently drop on an auth failure (a human still gates money). */
export function senderDomain(mail: Pick<ParsedMail, "from">): string {
  const addr = mail.from?.value?.[0]?.address ?? "";
  const at = addr.lastIndexOf("@");
  return at >= 0 ? addr.slice(at + 1).toLowerCase() : "";
}

/** The TriumphPay digest sender domain(s). The "$X paid over N invoices" digest branch cards
 *  ONLY when the sender is one of these (finding 4) — a body-text regex alone is a spoofable,
 *  unauthenticated path to card creation. Suffix-matched (a subdomain resolves). */
const TRIUMPHPAY_DIGEST_DOMAINS = ["triumphpay.com"] as const;

/** True when the sender domain is (a suffix of) a TriumphPay digest domain. Pure. */
export function isTriumphPayDigestSender(domain: string): boolean {
  const d = domain.toLowerCase();
  return TRIUMPHPAY_DIGEST_DOMAINS.some((allowed) => d === allowed || d.endsWith(`.${allowed}`));
}

/** The email's OWN body text with any quoted-reply tail stripped (finding 2). The tier/
 *  card-signal gate must judge only the text the SENDER actually typed — a self-quoted reply
 *  that echoes OUR OWN chase ("#31422-09568 $525.00") must not admit/tier/card the email on
 *  money that is ours. intake already strips this before extraction; the gate must match so a
 *  zero-yield reply is NOT carded from its quoted tail. The SUBJECT is left raw (never quoted
 *  content). Pure; total (a body with no quote markers is returned unchanged). */
function ownBody(mail: ParsedMail): string {
  return stripQuotedReply(mail.text ?? "");
}

/**
 * The STRONG card-bar signal (precision-v2). A zero-yield tier-1 email creates a needs-
 * review card ONLY when one of these holds — deliberately TIGHTER than the old "any
 * payment-intent token anywhere, or any CSV/PDF" bar, which carded dispatch chatter whose
 * BODIES/quoted threads happened to contain payment words, and every Syngin assignment
 * ratecon PDF:
 *   (a) PAYMENT_INTENT_RE matches the SUBJECT ALONE (not the body — ops bodies leak words);
 *   (b) a CSV attachment (unconditional — the Cox remittance carrier; offers never CSV);
 *   (c) a remit-NAMED PDF (voucher/VENDPYMT/remittance… filename — hasRemitNamedPdf);
 *   (d) the DECODED body carries a payment WORD (PAYMENT_WORD_RE) AND a $-amount (AMOUNT_RE)
 *       — a body that BOTH reads as a payment AND names money, the two-co-signal bar the
 *       tier-2 admission already trusts.
 * The generic-PDF-on-non-noise-subject admission is REMOVED. PURE; no I/O.
 */
export function hasStrongCardSignal(mail: ParsedMail): boolean {
  const subject = mail.subject ?? "";
  if (PAYMENT_INTENT_RE.test(subject)) return true; // (a) subject alone
  if (hasCsvAttachment(mail)) return true; // (b) CSV — unconditional
  if (hasRemitNamedPdf(mail)) return true; // (c) remit-NAMED PDF
  const body = ownBody(mail); // (d) decoded body (quoted reply stripped): payment word AND $
  if (PAYMENT_WORD_RE.test(body) && AMOUNT_RE.test(body)) return true;
  return false;
}

/** True when a header is present (any value) — used for List-Unsubscribe detection. */
function hasHeader(mail: ParsedMail, key: string): boolean {
  return (mail.headerLines ?? []).some((h) => h.key === key.toLowerCase());
}

/** The Precedence header value lowercased, or "" — bulk/list marks marketing/list mail. */
function precedenceOf(mail: ParsedMail): string {
  const raw = (mail.headerLines ?? []).find((h) => h.key === "precedence")?.line ?? "";
  return /precedence:\s*(\w+)/i.exec(raw)?.[1]?.toLowerCase() ?? "";
}

/**
 * NARROW EXEMPTION from the hard bulk markers (audit 2026-08-03) — the "transactional ESP"
 * case. Syngin sends every remittance through NetSuite / Oracle Email Delivery, which stamps
 * `List-Unsubscribe` on ALL its mail, transactional included. The hard-marker rule above was
 * written believing "a real remittance never carries these"; measured against the real
 * mailbox, ALL 96 Syngin payment notifications were killed by it, so the syngin-vendpymt
 * adapter had never once been handed a real voucher and not one Syngin payment ($16,200 of
 * open invoices) was ever booked.
 *
 * The exemption is deliberately TIGHT — it needs BOTH:
 *   (a) the SUBJECT carries payment intent (PAYMENT_INTENT_RE — "Payment Notification",
 *       "Remittance Advice", …). The subject alone, not the body: these ESP-sent notifications
 *       have an EMPTY body (the detail is entirely in the attachment), and judging on a body
 *       a marketing blast controls would re-open the false positives this kill switch closed.
 *   (b) a REMITTANCE-SHAPED ATTACHMENT is present (PDF/CSV/XLSX). A newsletter does not attach
 *       a voucher; this is what separates "Payment Notification + VENDPYMT190392.pdf" from
 *       "Your payment options are changing" with a tracking pixel.
 *
 * Both conditions are attacker-controllable in principle, so this only ever re-admits the mail
 * to TIER-2 COLLECTION — it books nothing. Every downstream guard still runs (injection scan,
 * email-auth downgrade, the three-signal matcher, and a human on the card).
 */
function isEspBorneRemittance(mail: ParsedMail): boolean {
  // Payment intent may be declared by the SUBJECT or by the ATTACHMENT'S OWN NAME. PAL's
  // advice (audit 2026-08-03) has a neutral subject ("Preowned Auto Logistics - JKX
  // LOGISTICS LLC") but attaches "Remittance Advice for JKX LOGISTICS LLC.pdf" — the intent
  // is in the filename. A filename is as sender-controlled as a subject, and the same
  // downstream guards apply either way, so accepting it widens nothing an attacker could not
  // already reach via the subject.
  const subject = mail.subject ?? "";
  const intent =
    PAYMENT_INTENT_RE.test(subject) ||
    (mail.attachments ?? []).some((a) => PAYMENT_INTENT_RE.test(a.filename ?? ""));
  if (!intent) return false;
  // A payment-intent subject that NAMES THE AMOUNT is self-evidencing and needs no attachment
  // — SuperPay's "$500.00 SuperPay from MBA Logistics LLC" (audit 2026-08-03) is a
  // transactional payment notice that Super Dispatch sends with List-Unsubscribe, so the hard
  // bulk kill silently dropped every one. The bar stays high: the TIGHT intent regex AND a
  // money amount, both in the subject. Marketing copy ("Save $50 today") matches neither.
  if (DOLLAR_AMOUNT_RE.test(subject)) return true;
  return hasAttachmentShape(
    mail,
    ["application/pdf", "text/csv", "application/csv",
     "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.ms-excel"],
    [".pdf", ".csv", ".xlsx", ".xls"]
  );
}

/**
 * The TIER-2 bulk-mail KILL SWITCH (PR #223). An UNKNOWN sender is dropped as noise —
 * regardless of any $-amount — when it looks like bulk/marketing mail: a List-Unsubscribe
 * header, a Precedence: bulk/list header, a marketing sender subdomain (e./email-/
 * newsletter/promo…), or a promo token in the subject/body (sale, % off, deal, alert…).
 * This is the fix for the HarborFreight / AdvanceAuto / palmoves tier-2 false positives.
 * PURE; no I/O.
 */
export function isBulkMail(mail: ParsedMail): boolean {
  // HARD structural bulk markers — these kill regardless of content (they are what caught the
  // HarborFreight/AdvanceAuto cases), EXCEPT when the mail is a remittance carried by a
  // transactional ESP (see below).
  const hardMarker =
    hasHeader(mail, "list-unsubscribe") ||
    ["bulk", "list", "junk"].includes(precedenceOf(mail));
  if (hardMarker && !isEspBorneRemittance(mail)) return true;

  // SOFT signals — a marketing-shaped sender subdomain OR a promo token. These are
  // over-broad (a broker might pay from a mail./news. subdomain, and "alert"/"deal" are
  // ordinary words), so a GENUINE payment-intent signal (PAYMENT_INTENT_RE — remittance/
  // ACH/"payment sent"/…) VETOES the soft kill (finding: don't drop a real unknown-broker
  // remittance just because it used "alert" or came from a mail. subdomain). The hard
  // structural markers above are NOT vetoed. tier-2 STILL requires a $-amount downstream,
  // so this veto only re-admits mail that both reads as a payment AND names an amount.
  const haystack = `${mail.subject ?? ""}\n${ownBody(mail)}`;
  const softHit = MARKETING_SENDER_RE.test(senderDomain(mail)) || PROMO_TOKEN_RE.test(haystack);
  if (!softHit) return false;
  return !PAYMENT_INTENT_RE.test(haystack); // payment intent vetoes a soft-only bulk kill
}

/**
 * EXTRACTION VETO for a KNOWN-PAYER newsletter/ops-noise email (the CarsArrive "recommended
 * loads" class — 39 phantom PaymentEvidence rows measured live 2026-07-13). A known payer
 * domain is tier-1 in relevanceOf: ALWAYS parsed. The NOISE_SUBJECT_RE / no-strong-signal
 * check there only demotes the ZERO-YIELD card decision (cardOnZeroYield=false) — it does NOT
 * stop extraction. So a marketing blast that happens to carry extractable numbers (advertised
 * load IDs + OFFERED rates) still runs the extractor and mints phantom "payments" from ad copy.
 *
 * This predicate is the HARD gate the card-demotion wasn't: a tier-1 email whose subject is a
 * recurring ops/noise/marketing shape AND that carries NO strong remittance signal has no
 * inbound money to extract. processGmailMessage vetoes EXTRACTION on it (AFTER archive — collection-
 * first: the .eml is still kept; only extraction + carding are skipped), exactly like the
 * negative-document veto.
 *
 * PRECISION: the veto fires only when the subject says operations/noise (or carries a hard bulk
 * marker) and the email has no strong inbound-payment signal. A generic PDF/image/XLSX is not a
 * direction signal: live assignment and rate-confirmation documents use those same containers.
 * CSV and remittance-named PDFs remain strong, as do a payment-intent subject or payment prose
 * that states an amount.
 *   (a) hasStrongCardSignal is FALSE — no payment-intent subject, and no body carrying BOTH a
 *       payment word AND an amount (a $-prefixed amount via hasStrongCardSignal, OR a BARE
 *       2-decimal amount "280.00" — matching the extractor's own $-optional tolerance). AND
 *   (c) the subject matches NOISE_SUBJECT_RE (recommended-loads / dispatch-confirmation / OTP /
 *       status-update / order-notification …), OR the email carries HARD bulk markers
 *       (List-Unsubscribe / Precedence:bulk — a newsletter never a remittance).
 * Only allowlisted (known-payer) mail is even eligible; unknown senders are handled by
 * tier-2 / isBulkMail. PURE; no I/O.
 */
/** A $-OPTIONAL money amount requiring 2 decimal places (cents) — "$280.00", "280.00", "1,200.00".
 *  Used ONLY by the newsletter veto's body check to match the extractor's own $-optional tolerance
 *  (syngin-vendpymt) WITHOUT the $-required AMOUNT_RE. The mandatory `.dd` cents keeps a bare load
 *  id (e.g. "22433354", no decimals) from reading as an amount. */
const BARE_DECIMAL_AMOUNT_RE = /\$?\s*\d{1,3}(?:,\d{3})*\.\d{2}\b|\$?\s*\d+\.\d{2}\b/;

export function isNoiseOnlyKnownPayer(mail: ParsedMail, allowlist: Set<string>): boolean {
  const domain = senderDomain(mail);
  if (!domain) return false;
  // Only KNOWN-payer (tier-1) mail is subject to this veto — an unknown sender is governed by
  // tier-2 admission + isBulkMail, not here.
  const known = [...allowlist].some((a) => domain === a || domain.endsWith(`.${a}`));
  if (!known) return false;
  // A strong source/subject/body signal wins. Generic attachments do not establish direction.
  if (hasStrongCardSignal(mail)) return false;
  // (b2) hasStrongCardSignal's body arm requires a $-PREFIXED amount, but real remittance prose
  // states money as a BARE decimal ("Order 17585493 remitted 280.00 via ACH") — the syngin-vendpymt
  // adapter itself parses $-optional amounts, so the extractor CAN book these. Mirror that tolerance
  // here so a body-only bare-decimal remittance is NOT vetoed: a payment word + a 2-DECIMAL amount
  // (the 2-decimal floor keeps bare 5+ digit LOAD IDS from reading as money — a load id has no cents).
  const body = ownBody(mail);
  if (PAYMENT_WORD_RE.test(body) && BARE_DECIMAL_AMOUNT_RE.test(body)) return false;
  // (c) Body-only, no strong signal + (noise subject OR hard bulk markers) → nothing to extract.
  const noiseSubject = NOISE_SUBJECT_RE.test(mail.subject ?? "");
  const hardBulk = hasHeader(mail, "list-unsubscribe") || ["bulk", "list", "junk"].includes(precedenceOf(mail));
  return noiseSubject || hardBulk;
}

/**
 * Decide relevance for one parsed email (PURE — no I/O). Two-tier COLLECTION-FIRST net,
 * reworked in PR #223 so KNOWN-PAYER DOMAIN ALONE no longer produces a needs-review card.
 *
 *  TIER 1 (sender domain is a suffix of an allowlisted payer domain): ALWAYS collected —
 *    parse is attempted, and an email whose adapters extract real lines ALWAYS yields
 *    evidence regardless of subject. cardOnZeroYield decides the ZERO-YIELD path only:
 *    it is true iff the email shows REMITTANCE INTENT (hasPaymentIntent) — a payment token
 *    or a CSV/PDF attachment. A known-payer ops/noise message (OTP, load offer, dispatch/
 *    assignment confirmation, status update, transport on hold, autoreply) shows NO intent
 *    (and often matches NOISE_SUBJECT_RE) → cardOnZeroYield=false → a zero-yield parse is
 *    LOGGED, not carded. This is the fix for the ~50 junk cards from acertus/acv/syngin/etc.
 *
 *  TIER 2 (unknown sender): the bulk-mail kill switch (isBulkMail) drops marketing/list
 *    mail regardless of $-signs. Otherwise collected ONLY when a payment-intent token
 *    co-occurs with a $-amount; such an email is intent-positive so cardOnZeroYield=true.
 *
 *  SKIP: everything else (pure noise) — logged and settled as skipped.
 */
export function relevanceOf(mail: ParsedMail, allowlist: Set<string>): Relevance {
  const domain = senderDomain(mail);

  // PURCHASE-RECEIPT direction guard (precision-v2): an email that says WE completed a
  // PURCHASE ("your purchase is completed") is money going OUT — a receipt for something we
  // bought, never a broker remittance in. Skip BEFORE any tier admission, regardless of the
  // (payment-worded) sender/subject. Fixture: the Ritchie Bros purchase confirmation.
  const receiptHaystack = `${mail.subject ?? ""}\n${mail.text ?? ""}`;
  if (PURCHASE_RECEIPT_RE.test(receiptHaystack)) {
    return { tier: "skip", reason: `purchase-receipt (outbound money) from ${domain || "?"}` };
  }

  // NOTE (PR-5 rework): the NEGATIVE-DOCUMENT guard (declines, void confirmations,
  // chargebacks, quotes/rate-cons, payment-failures) deliberately does NOT live here — a
  // tier-"skip" verdict would prevent archiveEmailOnce, losing the raw .eml (collection-first
  // violation: the veto must block EXTRACTION only, never the archive). It runs in
  // processGmailMessage AFTER the archive, and in wouldCardOnReview for the re-judge sweep.

  if (domain) {
    for (const allowed of allowlist) {
      if (domain === allowed || domain.endsWith(`.${allowed}`)) {
        // KNOWN payer: always collect + always parse. The zero-yield CARD decision is the
        // STRONG-signal bar (precision-v2 — hasStrongCardSignal): subject-alone payment
        // intent, a CSV, a remit-NAMED PDF, or a body with BOTH a payment word AND a
        // $-amount. A generic PDF (Syngin assignment ratecons) and a body-only payment word
        // (ops chatter / quoted threads) NO LONGER card. Ops/noise → logged only.
        const noiseSubject = NOISE_SUBJECT_RE.test(mail.subject ?? "");
        const intent = hasStrongCardSignal(mail);
        const noiseHit = !intent && noiseSubject;
        const reason = intent
          ? `known payer domain ${domain} with a strong remittance signal`
          : noiseHit
            ? `known payer domain ${domain} — recurring ops/noise subject, no strong signal (log-only on zero yield)`
            : `known payer domain ${domain} — no strong remittance signal (log-only on zero yield)`;
        return { tier: 1, reason, cardOnZeroYield: intent };
      }
    }
  }

  // TIER 2 — unknown sender. Kill bulk/marketing mail outright (regardless of $-signs).
  if (isBulkMail(mail)) {
    return {
      tier: "skip",
      reason: `unknown sender ${domain || "?"} — bulk/marketing mail (List-Unsubscribe/Precedence/promo)`,
    };
  }
  // Bank alerts are intent-WORDED outbound-money notices ("Zelle payment … has been
  // sent") — our money going out, never a broker remittance in. Skip before admission.
  if (domain && BANK_ALERT_SENDER_RE.test(domain)) {
    return { tier: "skip", reason: `bank-alert sender ${domain} — outbound-money notice` };
  }
  // TIER-2 ADMISSION judges only the SENDER'S OWN body (quoted reply stripped — finding 2):
  // a self-quoted reply that echoes OUR chase ("#31422-09568 $525.00") must NOT tier/card the
  // email on money that is ours. intake strips the same quote before extraction, so a stripped-
  // to-empty reply yields 0 rows AND (now) never tiers-in → no spurious needs-review card.
  const haystack = `${mail.subject ?? ""}\n${ownBody(mail)}`;
  // TIER-2 ADMISSION uses the BROADER PAYMENT_WORD_RE (bare payment/paid/settlement/
  // invoice), NOT the tight PAYMENT_INTENT_RE. This gate runs BEFORE parse, so a too-narrow
  // regex here DROPS real remittances forever (finding: the free-text adapter's own prose
  // "Payment was sent … for order #X … $1,200.00" is parseable but fails PAYMENT_INTENT_RE
  // because `was` sits between `payment` and `sent`). tier-2 ALSO requires a co-occurring
  // $-amount AND has already survived the bulk-mail kill switch, so the broader word regex
  // is safe here — those two co-signals carry the precision. The tight intent regex stays
  // the CARD decision (cardOnZeroYield below): a broadly-payment-worded unknown sender with
  // an amount is still worth a human's eyes if it parses to nothing.
  // ESP-BORNE REMITTANCE (audit 2026-08-03): a payment-intent SUBJECT plus a remittance-shaped
  // ATTACHMENT, from a sender whose ESP stamps bulk headers (NetSuite/Oracle → Syngin). The
  // amount co-signal below cannot fire for these — the body is EMPTY, every figure lives in the
  // attached voucher — so requiring a $-amount in the body would keep dropping them even after
  // the bulk-marker exemption. Admitted at tier 2; the attachment is then extracted and parsed
  // exactly like any other, and a zero-yield parse still surfaces to a human.
  if (isEspBorneRemittance(mail)) {
    const why = DOLLAR_AMOUNT_RE.test(mail.subject ?? "")
      ? "payment-intent subject naming an amount"
      : "payment-intent subject with a remittance attachment";
    return {
      tier: 2,
      reason: `unknown sender ${domain || "(no domain)"} — ${why}`,
      cardOnZeroYield: true,
    };
  }

  // Direction gate for unknown senders. An operations headline stays operations even when its
  // body or attached rate confirmation contains the generic word "payment" and a dollar amount.
  // Only an explicit payment subject or a known remittance container can override that direction.
  const operationsSubject = NOISE_SUBJECT_RE.test(mail.subject ?? "");
  const explicitPaymentSubject = PAYMENT_INTENT_RE.test(mail.subject ?? "");
  const remittanceCarrier = hasCsvAttachment(mail) || hasRemitNamedPdf(mail);
  if (operationsSubject && !explicitPaymentSubject && !remittanceCarrier) {
    return {
      tier: "skip",
      reason: `unknown sender ${domain || "(no domain)"} — operations subject without an inbound-payment source`,
    };
  }

  const hasWord = PAYMENT_WORD_RE.test(haystack);
  const hasAmount = DOLLAR_AMOUNT_RE.test(haystack);
  if (hasWord && hasAmount) {
    // Collected → a zero-yield parse cards for a human (payment word + amount = intent).
    return {
      tier: 2,
      reason: `unknown sender ${domain || "(no domain)"} with payment word + amount`,
      cardOnZeroYield: true,
    };
  }
  return {
    tier: "skip",
    reason: `no known payer domain and no payment-intent+amount signal (from ${domain || "?"})`,
  };
}

/**
 * Would this parsed email CARD under the CURRENT relevance + card-bar rules (precision-v2)?
 * PURE. Used by the nightly self-cleanup re-fetch (run.ts): an OPEN needs-review card whose
 * stored .eml, re-judged under today's tightened rules, no longer cards is EXPIRED. Cards iff
 * the email is a collected tier (1 or 2) AND its relevance says cardOnZeroYield — i.e. the
 * same STRONG-signal gate the message intake applies. A `skip` never cards. (TriumphPay >$0 digests
 * and remit-shaped-attachment cards are handled by their own guards and are NOT re-judged
 * here — the caller skips attachment-sourced cards, and a digest re-parse still cards.) */
export function wouldCardOnReview(mail: ParsedMail, allowlist: Set<string>): boolean {
  // A >$0 TriumphPay digest FROM the TriumphPay sender still cards (aggregate summary card).
  // The same sender gate as processGmailMessage (finding 4): a coincidental/spoofed digest body from
  // another sender is not a digest here — it falls through to the relevance re-judge below.
  const digest = isTriumphPayDigestSender(senderDomain(mail)) ? parseTriumphPayDigest(mail.text ?? "") : null;
  if (digest) return triumphPayDigestHasPayment(digest);
  // NEGATIVE-DOCUMENT verdict (PR-5): a decline / void confirmation / chargeback / quote /
  // payment-failure never cards — same subject-anchored judgment the live path applies AFTER
  // the archive (processGmailMessage). Here there is nothing to archive (the .eml is already stored
  // on the card), so the verdict simply expires/blocks the card.
  if (classifyNegativeDocument(mail.subject ?? "").negative) return false;
  const rel = relevanceOf(mail, allowlist);
  return rel.tier !== "skip" && rel.cardOnZeroYield === true;
}

/** One extracted blob, LABELED by its real origin so the caller can stamp the honest
 *  PaymentEvidence.method: the email's own text/plain-or-HTML body is "body" (method
 *  "email"); a decoded CSV/PDF/text attachment is "attachment" (method "email-attachment").
 *  The subject+body blob the caller prepends is likewise "body" (it is the sender's text). */
export interface LabeledBlob {
  text: string;
  origin: "body" | "attachment";
  /** Document-reader provenance for text transcribed from pixels.
   *  When set, the caller passes `{ amountUnverified: true, ...provenance }` as THIS blob's intake
   *  rawExtractForce (merged LAST — unclobberable) so every draft born from the OCR read records
   *  rawExtract.ocrModel (audit) and carries the unconditional hallucination cap. Absent on body /
   *  text-attachment blobs (they were read directly, not via OCR). */
  documentRead?: OpenRouterProvenance;
  /** The provider omitted/gapped pages or hit the bounded transcription cap. */
  documentReadIncomplete?: boolean;
}

/** A document-read candidate: an attachment (a scanned/image-only PDF, PNG, or JPEG) that
 *  produced no native text blob and is a MIME the unified Gemini reader accepts.
 *  extractBlobs returns these alongside the text blobs; processGmailMessage transcribes them before
 *  the ordinary adapter/injection pipeline. Carries
 *  the decoded bytes + normalized mime + name so the caller can size-guard, log, and cap. */
export type VisionCandidate = GmailDocumentCandidate;

/** extractBlobs' extended return shape (PR-6): the text blobs (unchanged semantics) PLUS the
 *  vision candidates (scanned-PDF/image attachments with no text layer). */
export interface ExtractedBlobs {
  blobs: LabeledBlob[];
  visionCandidates: VisionCandidate[];
}

/**
 * Extract every candidate text blob from one parsed email — the ATTACHMENT MATRIX
 * (attachments are the PRIMARY carrier: Cox remittances arrive as CSV attachments,
 * Syngin as PDF vouchers). In order:
 *   - the text/plain body (mailparser's `text`), when non-empty → origin "body";
 *   - else the HTML body converted to text (mailparser's `text` is already the HTML→text
 *     conversion when only HTML is present, matching the html-voucher adapter's expected
 *     NEWLINE-per-cell input — mailparser turns `<td>` cells into separate lines) → "body";
 *   - each PDF attachment's digital text layer (reuses readPdfText / unpdf) → "attachment".
 *     A PDF whose extracted text is empty/near-empty (a scanned image PDF) contributes NO text
 *     blob but is collected as a vision/document candidate so Gemini can read the pixels;
 *   - each TEXT-ISH attachment (text/csv, application/csv, text/plain, text/html, OR a
 *     .csv/.txt/.html filename regardless of declared MIME) decoded to a string with its
 *     charset → "attachment" — the cox-csv adapter exists precisely for these CSV remittances;
 *   - each XLSX/XLS/XLSM/XLSB spreadsheet attachment converted to CSV-shaped TEXT (SheetJS —
 *     PR-6) → "attachment", so the SAME text adapters + verbatim guard parse a workbook remittance;
 *   - each PNG/JPEG IMAGE attachment → a VISION CANDIDATE (a payment screenshot has no text).
 * Returns { blobs, visionCandidates }. An unknown binary contributes neither — the raw email is
 * still persisted as a Document so the original stays retrievable.
 */

export async function extractBlobs(mail: ParsedMail): Promise<ExtractedBlobs> {
  const blobs: LabeledBlob[] = [];
  const visionCandidates: VisionCandidate[] = [];
  // mailparser sets `text` from text/plain when present, else from the HTML part
  // (html-to-text). Either way it is the newline-per-cell text the adapters expect — and
  // it is the SENDER'S own body text, so its origin is "body" (method "email").
  // MARKUP-IN-THE-TEXT-PART (audit 2026-08-03): mailparser's `text` is normally either the
  // real text/plain part or its own HTML→text conversion. Super Dispatch, though, puts raw
  // HTML *inside* a part declared text/plain, so `text` is 44KB of markup and every adapter
  // sees tags instead of "You received $500.00 … Load ID: 51735". When the body still looks
  // like markup, convert it — preferring the real HTML part when one exists.
  const rawBody = (mail.text ?? "").trim();
  const looksLikeMarkup = /<\/?(?:html|body|table|div|td|tr|p|br)\b/i.test(rawBody);
  const body = looksLikeMarkup
    ? htmlToPlainText(typeof mail.html === "string" && mail.html ? mail.html : rawBody)
    : rawBody;
  if (body.length > 0) blobs.push({ text: body, origin: "body" });

  const attachments: Attachment[] = mail.attachments ?? [];
  for (const att of attachments) {
    const mime = (att.contentType ?? "").toLowerCase();
    const name = (att.filename ?? "").toLowerCase();
    const isPdf = mime === "application/pdf" || name.endsWith(".pdf");
    if (isPdf) {
      if (!Buffer.isBuffer(att.content)) continue;
      const text = await readPdfText(att.content);
      if (text && text.trim().length > 0) {
        // A DIGITAL text layer → a text blob (unchanged: the text path handles it, no vision spend).
        blobs.push({ text: text.trim(), origin: "attachment" });
      } else {
        // Empty text layer (scanned image PDF) → NO text blob, but a VISION candidate (PR-6).
        visionCandidates.push({ bytes: att.content, mime: "application/pdf", filename: att.filename ?? "scan.pdf" });
      }
      continue;
    }
    if (isTextishAttachment(att)) {
      const decoded = decodeTextAttachment(att).trim();
      if (decoded.length > 0) blobs.push({ text: decoded, origin: "attachment" });
      continue;
    }
    if (isXlsxAttachment(mime, name)) {
      // XLSX/XLS spreadsheet → CSV-shaped TEXT (NOT vision) so the existing adapters + verbatim
      // guard get real text. A parse failure/empty workbook → "" → no blob (never a vision path;
      // a spreadsheet is not a vision MIME). PR-6.
      if (!Buffer.isBuffer(att.content)) continue;
      const csv = xlsxToText(att.content).trim();
      if (csv.length > 0) blobs.push({ text: csv, origin: "attachment" });
      continue;
    }
    if ((mime === "image/png" || mime === "image/jpeg" || mime === "image/jpg" ||
         name.endsWith(".png") || name.endsWith(".jpg") || name.endsWith(".jpeg")) &&
        Buffer.isBuffer(att.content)) {
      // A PNG/JPEG (a payment SCREENSHOT) has no text at all → an OCR/vision candidate (PR-6).
      // PR-8 candidate-filter (size floor FIRST — skeptic B1): SKIP only sub-15KB images (signature
      // logos / tracking pixels) so the OCR budget goes to real receipts. A LARGE image is kept even
      // when inline/cid-encoded — an inline-pasted payment screenshot carries those same flags.
      if (!isOcrWorthyImage(att)) {
        console.warn(
          `[gmail-intake] document-skip-logo attachment=${JSON.stringify(att.filename ?? "(inline)")} bytes=${att.content.length} — sub-${MIN_OCR_IMAGE_BYTES}-byte logo/pixel image`
        );
        continue;
      }
      const normMime = mime === "image/png" || name.endsWith(".png") ? "image/png" : "image/jpeg";
      visionCandidates.push({ bytes: att.content, mime: normMime, filename: att.filename ?? "screenshot" });
      continue;
    }
    // else: other binary (unknown) — neither a text blob nor a vision candidate.
  }
  return { blobs, visionCandidates };
}

/**
 * PROVENANCE ARCHIVE (the success-path fix): persist ONE raw-email Document per collected
 * email, so a SUCCESSFULLY-parsed email keeps its original .eml (today only zero-yield emails
 * were archived). Idempotent by content: at-least-once redelivery must NOT mint a duplicate
 * Document, so we sha256 the raw bytes FIRST and reuse an existing org-scoped Document with
 * that hash (the (orgId, sha256) index makes the findFirst cheap) rather than uploading again.
 * Only on a genuine first sight do we uploadDocumentBytes (OUTSIDE the tx — a network op must
 * never span a withOrg tx) then createDocumentRow inside a withOrg tx (source "email", kind
 * "evidence", mime "message/rfc822").
 *
 * BEST-EFFORT primitive: returns null on a storage/DB failure. Callers without a durable
 * provider delivery may still surface a source-less review card. The connected Gmail bridge,
 * however, converts null into a retryable processing failure BEFORE extraction, because it has
 * a durable delivery ledger and must never advance a message into bookable evidence without an
 * archived original.
 */
export async function archiveEmailOnce(orgId: string, mail: ParsedMail, raw: Buffer): Promise<string | null> {
  try {
    const subject = (mail.subject ?? "(no subject)").slice(0, 200);
    const sha256 = sha256Hex(raw);
    // IDEMPOTENCY: reuse an already-archived Document with the same bytes for this org — a
    // redelivered/reprocessed email must not create a second .eml Document. (orgId, sha256)
    // is indexed. Read inside a withOrg tx so RLS scopes it to this tenant.
    const existing = await withOrg(orgId, (tx) =>
      tx.document.findFirst({ where: { orgId, sha256 }, select: { id: true } })
    );
    if (existing) return existing.id;

    // First sight: upload the bytes (network op, OUTSIDE any tx), then the row inside a tx.
    const uploaded = await uploadDocumentBytes(raw, {
      orgId,
      filename: `${subject.replace(/[^\w.-]+/g, "_").slice(0, 80) || "email"}.eml`,
      contentType: "message/rfc822",
    });
    if (!uploaded) return null; // storage unconfigured / write failed — best-effort null

    const doc = await withOrg(orgId, (tx) =>
      createDocumentRow(tx, {
        orgId,
        key: uploaded.key,
        sha256: uploaded.sha256,
        source: "email",
        kind: "evidence",
        mime: "message/rfc822",
        sizeBytes: uploaded.sizeBytes,
        filename: `${subject.slice(0, 80)}.eml`,
      })
    );
    return doc.id;
  } catch (e) {
    // NEVER throw — a provenance-archive failure must not block message intake.
    captureError(e, { scope: "gmail-intake.archiveEmailOnce", extra: { orgId } });
    return null;
  }
}

/** A connected Gmail delivery is durable and retryable, so losing its original is never an
 * acceptable fail-soft path. Throw before extraction; recon-bridge will retain the delivery in
 * Failed and retry it instead of recording source-less evidence or marking the message Processed. */
function requireConnectedGmailArchive(
  documentId: string | null,
  gmailSource: ConnectedGmailSource | undefined
): void {
  if (gmailSource && documentId === null) {
    throw new Error(
      "Connected Gmail message could not be archived; refusing to advance payment intake"
    );
  }
}

/**
 * Process one Gmail API raw message end-to-end within its org. Returns the outcome. Throws on a
 * transient failure so the durable delivery ledger can retry without advancing Gmail history; a
 * zero-yield parse is NOT a throw (it seeds a needs-review card and returns cleanly).
 */
export async function processGmailMessage(
  orgId: string,
  raw: Buffer,
  allowlist: Set<string>,
  noiseSenders: string[],
  /** MUTABLE per-RUN document budget (spend guard). `remaining` is decremented each time a scanned
   *  candidate is sent to OpenRouter; unread candidates receive an explicit needs-review receipt.
   *  Shared across every email in one run. */
  documentReadBudget: { remaining: number },
  /** The caller's frozen instant — threaded into surfaceNeedsReview's projection dual-write
   *  (never `new Date()` read inside this function). */
  now: Date,
  idempotencyKey?: string,
  options: {
    agentFailureMode?: "fail-soft" | "throw";
    aiTimeBudget?: ReconAiTimeBudget;
    /** Present only for the connected Gmail API bridge. If it is absent, the
     * intake makes no claim that it can open a provider thread. */
    gmailSource?: ConnectedGmailSource;
  } = {}
): Promise<GmailMessageIntakeOutcome> {
  const aiTimeBudget = options.aiTimeBudget ?? { remainingMs: RECON_AI_TIME_BUDGET_MS };
  const mail = await simpleParser(raw);
  const from = mail.from?.value?.[0]?.address ?? "?";
  const subject = mail.subject ?? "(no subject)";
  const gmailSourceStamp = options.gmailSource
    ? {
        gmailConnectionId: options.gmailSource.connectionId,
        gmailMessageId: options.gmailSource.messageId,
        gmailThreadId: options.gmailSource.threadId,
      }
    : {};

  // OWNER NOISE-SENDER OVERRIDE (precision-v2): a sender the owner marked as noise never
  // cards (the raw email is still archived by the normal flow only when it would card —
  // here we skip entirely, matching a `skip`). Checked BEFORE relevance/carding.
  if (isNoiseSender(from, noiseSenders)) {
    console.warn(
      `[gmail-intake] skip from=${from} subject=${JSON.stringify(subject)} — owner-marked noise sender`
    );
    return { tier: "skip", parsed: 0, needsReview: false };
  }

  // TRIUMPHPAY DAILY DIGEST (precision-v2): an aggregate, never line evidence (grand-total-
  // anchor trap). Parse the "$X paid over N invoices" line: $0 → pure noise skip; >$0 → ONE
  // needs-review card carrying the parsed summary, and NO PaymentEvidence row.
  //
  // SENDER GATE (finding 4): the digest branch is an UNAUTHENTICATED path to card creation —
  // any sender whose body happens to contain "$X paid over N invoices" would mint a card + an
  // R2 .eml. Gate it on the TriumphPay sender domain so only a real digest cards; a spoofed/
  // coincidental body falls through to the normal relevance net (where tier-2 still guards it).
  const digest = isTriumphPayDigestSender(senderDomain(mail)) ? parseTriumphPayDigest(mail.text ?? "") : null;
  if (digest) {
    if (!triumphPayDigestHasPayment(digest)) {
      console.warn(
        `[gmail-intake] skip from=${from} subject=${JSON.stringify(subject)} — TriumphPay digest, $0.00 paid`
      );
      return { tier: "skip", parsed: 0, needsReview: false };
    }
    const auth = readAuthResults(mail);
    const summary =
      `TriumphPay digest: $${digest.paidDollars} paid over ${digest.invoiceCount} invoice(s) ` +
      `yesterday — check TriumphPay portal.`;
    // Archive the raw digest email ONCE (provenance) and reuse it for the needs-review card.
    const digestDocumentId = await archiveEmailOnce(orgId, mail, raw);
    requireConnectedGmailArchive(digestDocumentId, options.gmailSource);
    try {
      await recordConnectedGmailDocument({
        orgId,
        documentId: digestDocumentId,
        gmailSource: options.gmailSource,
        raw,
        verifiedAt: now,
      });
    } catch (error) {
      // Navigation metadata is useful but never worth poisoning Gmail intake.
      // The exact API-ingestion receipt remains the fail-closed legacy proof.
      captureError(error, {
        scope: "gmail-intake.recordGmailDocumentSource",
        extra: { orgId, documentId: digestDocumentId },
      });
    }
    await surfaceNeedsReview(
      orgId,
      mail,
      raw,
      { tier: 1, reason: summary, cardOnZeroYield: true },
      auth,
      digestDocumentId,
      now,
      { reasoning: summary, entityId: idempotencyKey, ...gmailSourceStamp }
    );
    console.warn(
      `[gmail-intake] needs-review from=${from} subject=${JSON.stringify(subject)} — ${summary}`
    );
    return { tier: 1, parsed: 0, needsReview: true };
  }

  const relevance = relevanceOf(mail, allowlist);

  if (relevance.tier === "skip") {
    // One structured log line so a skipped email is never invisible (OWNER REQ 1).
    console.warn(
      `[gmail-intake] skip from=${from} subject=${JSON.stringify(subject)} — ${relevance.reason}`
    );
    return { tier: "skip", parsed: 0, needsReview: false };
  }

  const auth = readAuthResults(mail);
  // Archive the raw email ONCE (provenance) — after the relevance gate so pure-noise skips
  // never archive, but for EVERY collected email (success + zero-yield alike): a successfully-
  // parsed email now keeps its original .eml too. Best-effort (null on failure) — the
  // threaded id stamps PaymentEvidence.sourceDocumentId and is reused by surfaceNeedsReview.
  // A connected Gmail delivery has a durable retry ledger, so null is a hard stop before any
  // extraction or evidence write. Non-connected callers retain the best-effort review behavior.
  const sourceDocumentId = await archiveEmailOnce(orgId, mail, raw);
  requireConnectedGmailArchive(sourceDocumentId, options.gmailSource);
  try {
    await recordConnectedGmailDocument({
      orgId,
      documentId: sourceDocumentId,
      gmailSource: options.gmailSource,
      raw,
      verifiedAt: now,
    });
  } catch (error) {
    // Duplicate raw messages may legitimately exist in two connected mailboxes.
    // Preserve extraction even when the one-document proof keeps its first link.
    captureError(error, {
      scope: "gmail-intake.recordGmailDocumentSource",
      extra: { orgId, documentId: sourceDocumentId },
    });
  }

  // ═══ REC-3 — the REASONING agent is the FALLBACK, not the front door (DEFECT_LOG C-48) ═══
  // It used to run HERE, replacing the adapter pipeline whenever RECON_AGENT_ENABLED was set.
  // agentIntakeEmail stamps AT MOST ONE draft per email and reads `mail.text` only, so every
  // batch remittance lost N−1 rows and every attachment-borne voucher lost all of them —
  // measured 2026-08-17: 47 already-paid invoices ($23,700) still open. The adapters now run
  // first over EVERY blob; the agent runs only where they comprehend nothing (`understood === 0`).

  // NEGATIVE-DOCUMENT veto (PR-5) — AFTER the archive, BEFORE extraction (collection-first:
  // the veto blocks EXTRACTION only, NEVER the archive — an adversarial-review catch: a
  // pre-archive tier-"skip" lost both the .eml AND the card). A subject announcing a decline /
  // void confirmation / chargeback / quote / payment-failure means NO inbound money exists —
  // the free-text extractor / LLM fabricated evidence rows from exactly these ("request …
  // declined … $550", "Payment #4471 was voided"). Subject-anchored: a batch remittance
  // listing a voided/cancelled sibling mid-body never announces it in the subject, so its
  // paid lines still reach intake below. Logged like the intent-negative zero-yield path.
  const negativeDoc = classifyNegativeDocument(mail.subject ?? "");
  if (negativeDoc.negative) {
    console.warn(
      `[gmail-intake] negative-document tier=${relevance.tier} class=${negativeDoc.class} from=${from} subject=${JSON.stringify(subject)} — archived, extraction + card skipped (no inbound money)`
    );
    return { tier: relevance.tier, parsed: 0, needsReview: false, weakIntent: true };
  }

  // NEWSLETTER / OPS-NOISE veto (2026-07-13) — AFTER the archive, BEFORE extraction (same
  // collection-first law as the negative-doc veto above: archive kept, extraction skipped). A
  // KNOWN-payer marketing blast ("ATTENTION: CarsArrive has recommended loads for you!") is
  // tier-1 → always parsed, and the relevanceOf noise check only demoted the CARD, not the
  // extraction — so the extractor mined advertised load IDs + OFFERED rates into 39 phantom
  // PaymentEvidence rows (measured). isNoiseOnlyKnownPayer is the hard gate: noise/bulk subject
  // AND no strong remittance signal → no inbound money → skip extraction. A real remittance has
  // a strong signal (CSV / remit PDF / payment-word body + amount) and is NOT vetoed.
  if (isNoiseOnlyKnownPayer(mail, allowlist)) {
    console.warn(
      `[gmail-intake] noise-only-known-payer tier=${relevance.tier} from=${from} subject=${JSON.stringify(subject)} — archived, extraction + card skipped (newsletter/ops noise, no remittance signal)`
    );
    return { tier: relevance.tier, parsed: 0, needsReview: false, weakIntent: true };
  }

  // Prepend a "Subject: <subject>" blob so subject-anchored adapters (acertus-confirmation,
  // montway-reply) can read the subject line — extractBlobs returns body/attachments only.
  // The subject+body blob is the SENDER'S OWN text → origin "body" (method "email").
  const { blobs: extracted, visionCandidates } = await extractBlobs(mail);
  const normalizedBody = extracted.find((blob) => blob.origin === "body")?.text ?? mail.text ?? "";
  const subjectBlob: LabeledBlob = { text: `Subject: ${subject}\n${normalizedBody}`, origin: "body" };
  // The subject/body composite is the one body input. Do not also send the bare
  // body through deterministic adapters and the paid text fallback a second time.
  const blobs: LabeledBlob[] = [
    subjectBlob,
    ...extracted.filter((blob) => blob.origin === "attachment"),
  ];
  // Transcribe scanned/image-only candidates before injection scanning and
  // deterministic intake. The helper owns all provider/byte/concurrency budgets;
  // this orchestrator only merges its ordinary attachment blobs and receipt count.
  const documentBatch = await readGmailDocumentCandidates({
    candidates: visionCandidates,
    documentReadBudget,
    aiTimeBudget,
  });
  blobs.push(...documentBatch.blobs);
  const unreadDocumentCount = documentBatch.unreadDocumentCount;

  const domain = senderDomain(mail);
  // SPOOF GUARD (finding 1): the From-derived domain is only trusted as a PAYER signal by
  // intake when the sender is AUTHENTICATED. Treat dkim OR spf = pass as authenticated; a
  // missing/failing/unknown result leaves the domain a display hint only, never a payer.
  const senderAuthenticated = auth.dkim === "pass" || auth.spf === "pass";

  // PR-7 PROVENANCE VERDICTS — computed ONCE per email, threaded to every intake call as a
  // rawExtract STAMP. Both are PURE (logic lives in email-auth.ts / injection-scan.ts):
  //   (a) EMAIL-AUTH: the full DMARC/DKIM-alignment verdict over ALL Authentication-Results
  //       headers (computeEmailAuthVerdict prefers Gmail's own — authserv-id mx.google.com —
  //       so an attacker-pre-attached forged A-R header can't launder a spoof; skeptic C1). A
  //       dmarc=fail or an unaligned dkim=pass with no aligned pass DOWNGRADES the card
  //       (spoofed-From remittance) — capped at needs-review by the match-time guard.
  //       Missing/unknown auth NEVER downgrades.
  //   (b) INJECTION: the deterministic prompt-injection pre-scan over EVERY text surface that
  //       feeds extraction (skeptic B3/B4 scan-gap fix): the concatenation of all LabeledBlob
  //       texts — blobs[0] is `Subject: <subject>\n<body>`, the rest are attachment-derived
  //       text (CSV / PDF text layer / xlsx→CSV) — plus the raw HTML for the hidden-content
  //       detectors. A subject-line or attachment payload is scanned exactly like a body one.
  //       (The pixel path is transcribed before this scan and remains amount-unverified.)
  // NEITHER drops the email or skips extraction (collection-first) — they only STAMP so the
  // matcher can cap. archiveEmailOnce already ran above (archive-first is law).
  const authLines = (mail.headerLines ?? [])
    .filter((h) => h.key === "authentication-results")
    .map((h) => h.line);
  const emailAuth: EmailAuthVerdict = computeEmailAuthVerdict({
    authResultsHeader: authLines.join("\n"),
    fromDomain: domain,
  });
  const rawHtml = typeof mail.html === "string" ? mail.html : null;
  const injection = scanForInjection({
    text: buildGmailIntakeScanText(blobs.map((b) => b.text)),
    html: rawHtml,
  });
  // The stamp merged onto every inserted draft's rawExtract (only non-empty keys). injectionFlags
  // is present ONLY when suspicious (an empty array would read as "not suspicious" anyway, but we
  // keep the JSON tidy — the match-time read treats absent === not-suspicious). emailAuth is always
  // stamped so a card can SHOW honest provenance (dkim/spf/dmarc/aligned) even when clean.
  const provenanceStamp: Record<string, unknown> = { emailAuth, ...gmailSourceStamp };
  if (injection.suspicious) provenanceStamp.injectionFlags = injection.reasons;
  if (emailAuth.downgrade || injection.suspicious) {
    // One structured log line so a downgraded email is never invisible (parity with the
    // negative-document / needs-review logging). Never logs amounts.
    console.warn(
      `[gmail-intake] provenance-downgrade from=${from} dmarc=${emailAuth.dmarc ?? "?"} aligned=${emailAuth.aligned ?? "?"} injection=${injection.suspicious ? injection.reasons.join("|") : "none"} — evidence capped at needs-review`
    );
  }

  let parsed = 0;
  let understood = 0; // rows INSERTED + DEDUPED + cards — i.e. lines intake COMPREHENDED
  let documentZeroYieldCount = 0;
  let deferredAttachmentCount = 0;
  let incompleteDocumentCount = 0;
  let incompleteBodyCount = 0;
  for (const blob of blobs) {
    // AI-READ MONEY CAP: a scanned-document blob stamps EVERY draft it yields
    // with amountUnverified=true UNCONDITIONALLY. A plausible transcription is not independent
    // evidence that the printed amount is correct, so human review remains the only honest guard.
    // The model id is retained for audit. STRUCTURALLY UNCLOBBERABLE (skeptic A1): the
    // cap rides rawExtractForce, which intakeDrafts merges LAST — a draft-side amountUnverified key
    // (even a hypothetical future extractor emitting `false`) can never win. The PR-7 provenance
    // stamp stays on rawExtractStamp with its draft-keys-win semantics (correct there) → match.ts
    // caps OCR rows at 'ambiguous' → scanned-paper evidence NEVER auto-books.
    const ocrForce: Record<string, unknown> | null = blob.documentRead
      ? {
          [AMOUNT_UNVERIFIED_KEY]: true,
          // Keep the historical key for existing metrics and add the complete
          // unified provider receipt for audits and model-quality analysis.
          ocrModel: blob.documentRead.model,
          aiProvider: blob.documentRead.provider,
          aiModel: blob.documentRead.model,
          aiRequestId: blob.documentRead.requestId,
          aiPromptTokens: blob.documentRead.promptTokens,
          aiCompletionTokens: blob.documentRead.completionTokens,
        }
      : null;
    // Provider ids are bridge-owned facts, not extractor output. Force them
    // last just like the OCR safety cap so an attachment cell or model response
    // cannot replace the thread a source link opens.
    const trustedSourceForce =
      Object.keys(gmailSourceStamp).length > 0
        ? { ...(ocrForce ?? {}), ...gmailSourceStamp }
        : ocrForce;
    // The SAME intake contract as the manual-paste route — one call per blob. intake
    // dedupes on (ref, amount, date) + against stored rows, so at-least-once redelivery
    // (the crash-semantics retry) is safe. senderDomain enables the payer-domain fallback.
    // PROVENANCE: stamp the archived source Document + the HONEST method per blob origin
    // ("email" for the subject/body text, "email-attachment" for a CSV/PDF/OCR attachment blob).
    const res = await intakeEvidence(orgId, blob.text, {
      senderDomain: domain,
      senderAuthenticated,
      sourceDocumentId,
      method: blob.origin === "attachment" ? "email-attachment" : "email",
      // PR-7: stamp the email's provenance verdicts onto every inserted row so the matcher caps
      // a spoofed-From / injection-laden email at needs-review (it can never auto-book).
      rawExtractStamp: provenanceStamp,
      // PR-8: OCR blobs force the unconditional amountUnverified cap + ocrModel LAST (wins).
      rawExtractForce: trustedSourceForce,
      aiTimeBudget,
      receivedAt: now,
    });
    parsed += res.parsed;
    const comprehended = res.parsed + res.deduped + res.cards;
    const fallbackIncomplete = res.aiFallbackDeferred || res.aiFallbackUnavailable;
    // Every attachment is an independent collection unit, including a digital
    // PDF/CSV text layer that did not need Gemini transcription. A successfully
    // completed zero-row fallback for an unfamiliar attachment must remain
    // visible even when the subject/body or a sibling parsed. Do not duplicate
    // the deferred/unavailable reason, and retain the explicit negative-document
    // veto for quotes/declines/voids that do not represent inbound money.
    if (
      blob.origin === "attachment" &&
      comprehended === 0 &&
      !fallbackIncomplete &&
      !classifyNegativeDocument(blob.text).negative
    ) {
      documentZeroYieldCount += 1;
    }
    if (
      blob.origin === "attachment" &&
      fallbackIncomplete
    ) {
      deferredAttachmentCount += 1;
    }
    if (blob.origin === "attachment" && blob.documentReadIncomplete === true) {
      incompleteDocumentCount += 1;
    }
    if (blob.origin === "body" && fallbackIncomplete) {
      incompleteBodyCount += 1;
    }
    // "Understood" = the email was PARSED, even if every line collided with an
    // already-collected (ref, amount, date) row. A redelivered / duplicate-content email
    // that fully dedupes returns parsed=0 but deduped>0 — it is NOT zero-yield, it is
    // ALREADY-COLLECTED, and must NOT surface as a spurious "no remittance line could be
    // extracted" needs-review card (the inverse-of-under-flag law: never present a
    // correctly-parsed email to the owner as unparseable).
    understood += comprehended;
  }

  // A partial success must not hide an unread sibling attachment. Every attachment
  // that passed the document-candidate gates already survived the image-logo floor /
  // scanned-PDF checks, so its unread state is itself enough to require one stable,
  // source-linked review item. Do not re-apply the subject/body intent gate here: a
  // neutral-subject payment screenshot has no text signal until the reader succeeds.
  if (
    unreadDocumentCount > 0 ||
    documentZeroYieldCount > 0 ||
    deferredAttachmentCount > 0 ||
    incompleteDocumentCount > 0 ||
    incompleteBodyCount > 0
  ) {
    const unreadReason = unreadDocumentCount > 0
      ? `${unreadDocumentCount} scanned attachment(s) could not be read. `
      : "";
    const zeroYieldReason = documentZeroYieldCount > 0
      ? `${documentZeroYieldCount} document attachment(s) were read but yielded no remittance line. `
      : "";
    const deferredReason = deferredAttachmentCount > 0
      ? `${deferredAttachmentCount} attachment(s) could not be completely processed by AI extraction. `
      : "";
    const bodyReason = incompleteBodyCount > 0
      ? "The email body could not be completely processed by AI extraction. "
      : "";
    const incompleteDocumentReason = incompleteDocumentCount > 0
      ? `${incompleteDocumentCount} scanned attachment(s) had an incomplete transcription. `
      : "";
    const reasoning =
      `Document intelligence needs review. ${unreadReason}${zeroYieldReason}${deferredReason}${incompleteDocumentReason}${bodyReason}` +
      `Review the original email before reconciling it; any successfully extracted rows remain available.`;
    await surfaceNeedsReview(orgId, mail, raw, relevance, auth, sourceDocumentId, now, {
      entityId: idempotencyKey,
      reasoning,
      ...gmailSourceStamp,
      protectUnreadDocument: unreadDocumentCount > 0,
      protectDocumentEvidence:
        documentZeroYieldCount > 0 ||
        deferredAttachmentCount > 0 ||
        incompleteDocumentCount > 0,
      protectIncompleteExtraction:
        incompleteBodyCount > 0 || incompleteDocumentCount > 0,
    });
    console.warn(
      `[gmail-intake] needs-review tier=${relevance.tier} unreadDocuments=${unreadDocumentCount} documentZeroYield=${documentZeroYieldCount} deferredAttachments=${deferredAttachmentCount} incompleteDocuments=${incompleteDocumentCount} incompleteBody=${incompleteBodyCount} — original retained for human review`
    );
    return { tier: relevance.tier, parsed, needsReview: true };
  }

  if (understood === 0) {
    // ═══ REC-3 AGENT FALLBACK — the deterministic pipeline comprehended nothing ═══════════
    // Only now does AI classify the email and optionally suggest a Billing record. Its result is
    // advisory only: source readers own payment facts, and no booked load amount is copied into
    // PaymentEvidence. The negative-document and noise-only vetoes returned earlier.
    if (isReconAgentEnabled()) {
      const out = await agentIntakeEmail(orgId, mail, sourceDocumentId, {
        failureMode: options.agentFailureMode ?? "fail-soft",
      });
      console.warn(
        `[gmail-intake] ai-classification tier=${relevance.tier} from=${from} subject=${JSON.stringify(subject)} — ${out.reason}${out.matchedLoadNumber ? ` (load ${out.matchedLoadNumber})` : ""}`
      );
      if (out.reviewRecommended) {
        await surfaceNeedsReview(orgId, mail, raw, relevance, auth, sourceDocumentId, now, {
          entityId: idempotencyKey,
          reasoning: out.reason,
          ...gmailSourceStamp,
        });
        return { tier: relevance.tier, parsed: 0, needsReview: true };
      }
      // AI found no payment either. Fall through to the existing zero-yield law below.
    }

    // COUNTERWEIGHT (PR #223): parse was ALREADY attempted above on EVERY blob (body +
    // CSV/PDF attachments) — an email whose adapters extracted real lines took the return
    // below and NEVER reaches here, regardless of an ops-y subject. So this branch is a
    // GENUINE zero-yield: nothing inserted, deduped, or carded.
    //
    // THE REMITTANCE-INTENT GATE: a zero-yield email is CARDED for a human ONLY when it
    // showed payment intent (relevance.cardOnZeroYield — a payment token or a CSV/PDF
    // attachment). Known-payer DOMAIN ALONE no longer cards: an ops/noise message (OTP,
    // load offer, dispatch/status/hold, autoreply) is intent-negative → LOGGED with the
    // structured line and settles as skipped, exactly like a `skip`. This is the fix for the
    // ~50 junk needs-review cards prod surfaced from known payer domains.
    if (!relevance.cardOnZeroYield) {
      console.warn(
        `[gmail-intake] intent-negative zero-yield tier=${relevance.tier} from=${from} subject=${JSON.stringify(subject)} — no payment intent, logged not carded — ${relevance.reason}`
      );
      // Treated like a deliberate skip for the counts: collected but produced no card.
      // The raw email is STILL archived (above) — full provenance is the point: even a
      // logged-not-carded email keeps its retrievable original Document.
      return { tier: relevance.tier, parsed: 0, needsReview: false, weakIntent: true };
    }
    // Intent-positive zero-yield: the under-flag law still holds — surface an explicit
    // needs-review card + raw Document so a real-but-unparseable remittance is never lost.
    // Reuse the already-archived Document (provenance) rather than uploading a second time.
    await surfaceNeedsReview(orgId, mail, raw, relevance, auth, sourceDocumentId, now, {
      entityId: idempotencyKey,
      ...gmailSourceStamp,
    });
    console.warn(
      `[gmail-intake] needs-review tier=${relevance.tier} from=${from} subject=${JSON.stringify(subject)} — payment intent but no evidence extracted (dkim=${auth.dkim ?? "?"} spf=${auth.spf ?? "?"})`
    );
    return { tier: relevance.tier, parsed: 0, needsReview: true };
  }

  return { tier: relevance.tier, parsed, needsReview: false };
}
