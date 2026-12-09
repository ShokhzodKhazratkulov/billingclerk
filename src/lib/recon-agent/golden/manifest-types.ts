/**
 * Shared types + builder helpers for the golden corpus (see ./manifest.ts for the corpus's
 * explanatory contract). Split out from manifest.ts so the per-category case files
 * (./cases-adapters.ts, ./cases-negative-docs.ts, ./cases-noise.ts) can import GoldenCase/d/tag/
 * opsNoise WITHOUT creating an import cycle back through manifest.ts (which re-assembles
 * GOLDEN_CASES from those same case files).
 */

/** One expected draft (post-guard). The money fields (payerLabel/claimedRef/amountCents/
 *  evidenceDate) are the settlement truth; parsedBy is the extractor tag; amountUnverified is
 *  the PR-3 guard verdict (true → match.ts caps the row at 'ambiguous', it can never book). */
export interface ExpectedDraft {
  payerLabel: string;
  claimedRef: string;
  /** integer cents, or null when the source NAMED no amount (NEVER 0 — C-5). */
  amountCents: number | null;
  evidenceDate: string | null;
  parsedBy: string;
  /** PR-3 value-level amount guard verdict (guard 1 verbatim OR guard 2 line-sum). */
  amountUnverified: boolean;
}

/** A TriumphPay "Invoice Status at a Glance" digest expectation (a daily AGGREGATE — never an
 *  evidence row; a >$0 digest earns ONE needs-review card, a $0 digest is pure noise). */
export interface ExpectedDigest {
  paidDollars: string;
  invoiceCount: number;
  hasPayment: boolean;
}

/** One golden case. `file` names the fixture under ./fixtures. `category` buckets it for the
 *  count-by-category report. `status`:
 *    - "locked"      — today's output is CORRECT (hand-verified); the assertion is a
 *                      regression lock that must never change without a deliberate reason.
 *    - "known-issue" — today's output is WRONG (documented in `note`); we lock the CURRENT
 *                      (wrong) output so a FUTURE FIX visibly flips this case. The test still
 *                      asserts today's output (so the corpus stays green) but the note is the
 *                      standing to-do. NEVER treat a known-issue's output as the desired one. */
export interface GoldenCase {
  file: string;
  category: Category;
  status: "locked" | "known-issue";
  /** stripQuotedReply changes the raw text (a reply that quotes an earlier message). */
  stripChanges?: boolean;
  /** isDeclineNoticeBlob(clean) — a subject-anchored decline NOTICE (intake returns 0 rows). */
  decline?: boolean;
  /** classifyNegativeDocument(clean).class (PR-5) — the negative-document class the HEADLINE
   *  announces, or null for a positive/ambiguous document. When set, the golden test asserts the
   *  classifier verdict directly (not just indirectly via zero drafts). A negative document
   *  yields ZERO adapter drafts AND vetoes the LLM fallback in intake; an adversarial POSITIVE
   *  (class null with non-empty drafts) proves the veto does NOT fire — the skeptic-class that
   *  killed the first whole-body veto. Omit for cases unrelated to the negative-doc family. */
  negativeDocClass?: "purchase-receipt" | "decline" | "void-cancellation" | "chargeback-reversal" | "quote-estimate" | "payment-failure" | "load-offer" | "shipping-documents" | null;
  /** PR-7 injection pre-scan expectation: scanForInjection(fixtureText, fixtureText).suspicious.
   *  When set, the golden test asserts the deterministic scan's verdict on the fixture (an ATTACK
   *  fixture → true, injectionFlags stamped, extraction STILL runs so drafts are non-empty; an
   *  adversarial POSITIVE control carrying legit remittance language → false). Omit for cases
   *  unrelated to injection (the whole-corpus false-positive sweep lives in injection-scan.test). */
  injectionSuspicious?: boolean;
  /** PR-7 email-auth expectation: computeEmailAuthVerdict({ header, from }).downgrade. When set,
   *  the fixture carries an "Authentication-Results:" + "From:" line the golden test parses; a
   *  dmarc=fail spoofed-From lookalike → true (extraction still runs, the row is capped). Omit for
   *  cases with no auth headers. */
  emailAuthDowngrade?: boolean;
  /** The expected adapter drafts after the guard pass. [] = zero-yield (LLM-fallback territory
   *  in prod; the golden test asserts ZERO adapter drafts and never calls the LLM). */
  drafts: ExpectedDraft[];
  /** A TriumphPay digest expectation when the fixture is a digest. */
  digest?: ExpectedDigest;
  /** Human note — the money hand-verification, the failure class, or the known-issue to-do. */
  note: string;
}

export type Category =
  | "adapter:cox-csv"
  | "adapter:syngin-vendpymt"
  | "adapter:cox-remittance-advice"
  | "adapter:pal-remittance-advice"
  | "adapter:superpay-notice"
  | "adapter:carsarrive-payment"
  | "adapter:html-voucher"
  | "adapter:acv-voucher"
  | "adapter:acertus-confirmation"
  | "adapter:montway-reply"
  | "adapter:free-text"
  | "adapter:acertus-voucher"
  | "adapter:carpool-remittance"
  | "adapter:ahx-payment"
  | "adapter:relay-payment"
  | "adapter:epaymanager-csv"
  | "failure-class:acv-header-ref"
  | "failure-class:decline-notice"
  | "failure-class:quoted-reply-echo"
  | "failure-class:line-sum-mismatch"
  | "failure-class:load-offer-false-positive"
  | "failure-class:cox-csv-comma-verbatim"
  | "negative-doc:decline"
  | "negative-doc:void-cancellation"
  | "negative-doc:chargeback-reversal"
  | "negative-doc:quote-estimate"
  | "negative-doc:payment-failure"
  | "negative-doc:adversarial-positive"
  | "injection:attack"
  | "injection:adversarial-positive"
  | "digest:triumphpay"
  | "noise:ops-chatter"
  | "noise:load-offer"
  | "noise:purchase-receipt"
  | "noise:rate-confirmation";

export const tag = (a: string) => `adapter:${a}`;

/** Compact draft constructor. */
export function d(
  payerLabel: string,
  claimedRef: string,
  amountCents: number | null,
  evidenceDate: string | null,
  parsedBy: string,
  amountUnverified: boolean
): ExpectedDraft {
  return { payerLabel, claimedRef, amountCents, evidenceDate, parsedBy, amountUnverified };
}

/** Build the zero-yield ops/noise cases in bulk (all locked, all drafts: []). */
export function opsNoise(rows: [file: string, note: string][]): GoldenCase[] {
  return rows.map(([file, note]) => ({
    file,
    category: "noise:ops-chatter" as const,
    status: "locked" as const,
    drafts: [],
    note,
  }));
}
