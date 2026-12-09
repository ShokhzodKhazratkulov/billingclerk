/**
 * Reconciliation agent (REC-1) — the PURE three-signal matching core. No db/fetch.
 * L2 is LAW (roadmap §2/§5.1): "three signals or no match" — a match is load-id +
 * payer + amount, ALL THREE agree, or it isn't a match. Id-alone produced false hits
 * in the audit (ids collide and get reused across brokers); this module encodes that
 * discipline so a REC-2 book can only fire on an "exact" outcome.
 *
 * The matcher takes ONE piece of evidence + the candidate loads whose normalized ref
 * equals the evidence's normalized ref (the run.ts I/O layer does the DB lookup by
 * (orgId, normalizedRef) and hands the candidates in as DATA). It NEVER writes money.
 *
 * MONEY (C-5): every amount is integer CENTS, compared as integers only. The amount
 * signal reuses the shared fee helper (fee.ts) — the same half-up QuickPay tolerance
 * qbo/invoice-sync applies (net = gross − round(gross×fee%)), never re-implemented.
 */
import { normalizeRef, normalizePayerName, isVinShape } from "@/lib/recon-agent/normalize";
import { amountWithinFeeTolerance } from "@/lib/recon-agent/fee";
import type { PayerSuggestion } from "@/lib/recon-agent/payer-alias-resolve";
import { openBalanceCents } from "@/lib/money";

/** The evidence side of a match (a parsed remittance line's already-resolved facts).
 *  normalizedRef is precomputed by the caller (= normalizeRef(claimedRef)); customerId
 *  is the resolved payer's Customer id or null (unresolved). */
export interface EvidenceForMatch {
  evidenceId: string;
  payerLabel: string;
  /** Resolved payer Customer id, or null when the payer name matched no broker. */
  customerId: string | null;
  claimedRef: string;
  normalizedRef: string;
  /** Integer cents, or null when the evidence named NO amount (C-5). */
  amountCents: number | null;
  /** PR-3 value-level guard verdict (rawExtract.amountUnverified). TRUE iff the amount could
   *  NOT be grounded in the source text (verbatim guard 1) or the blob's line-sum failed its
   *  stated total (guard 2). When true, an unpaid invoice stays 'ambiguous'; an
   *  independently proven settled invoice needs no payment action. An ungrounded
   *  amount must never produce the 'exact' mark-paid outcome (C-2: enforced here,
   *  server-side, not merely drawn). LEGACY rows have this undefined/false → treated as
   *  verified (the flag only demotes when explicitly true; the existing queue is unbroken). */
  amountUnverified?: boolean;
  /** PR-7 deterministic INJECTION pre-scan verdict (rawExtract.injectionFlags non-empty). TRUE iff
   *  the source email carried hidden HTML / zero-width obfuscation / agent-directed instruction
   *  phrasing. When true the matcher CAPS the outcome at 'ambiguous' — a payment carried in an
   *  injection-laden email can never auto-book (C-2: enforced here, not merely drawn). Checked
   *  BEFORE the amount signal, so it wins over an otherwise-'exact' three-signal agreement.
   *  LEGACY/unstamped rows are undefined/false → untouched (only demotes when explicitly true). */
  injectionSuspicious?: boolean;
  /** PR-7 EMAIL-AUTH downgrade verdict (rawExtract.emailAuth.downgrade). TRUE iff the source
   *  email's DMARC/DKIM-alignment verdict was spoof-relevant (dmarc=fail, or a dkim=pass for a
   *  domain that does NOT org-align with From and no aligned pass). When true the matcher CAPS the
   *  outcome at 'ambiguous' — a spoofed-From remittance must never satisfy the payer signal into
   *  an 'exact' mark-paid. MISSING/UNKNOWN auth never sets this (the verdict's own recall-safe
   *  policy). LEGACY/unstamped rows are undefined/false → untouched. */
  emailAuthDowngrade?: boolean;
  /** Receipt-relative date guard. A suspect date routes to human review. */
  dateImplausible?: boolean;
}

/** ONE candidate load whose normalized loadNumber equals the evidence's normalizedRef.
 *  The caller pre-filters to this set; the matcher decides among them. */
export interface LoadCandidate {
  financialsId: string;
  loadNumber: string | null;
  /** The load's VIN (Load.vin), or null when unpopulated. When the evidence's ref is
   *  VIN-shaped (17 alnum chars, no I/O/Q), the matcher ALSO joins on this by exact,
   *  case-insensitive VIN — the Manheim-remittance-carries-a-VIN case (PR #223). */
  vin: string | null;
  customerId: string | null;
  customerName: string;
  /** Settlement gross, integer cents (Financials.grossRate). */
  grossRateCents: number;
  invoiceStatus: string;
  /** Canonical ledger projections. Older audit-only callers omit these and
   * cannot prove that a payment Decision may close. NULL is unknown, not zero. */
  paidAmountCents?: number | null;
  writeOffCents?: number | null;
  /** ISO string or null. */
  paidDate: string | null;
  /** The broker's factoring/QuickPay fee %, 0–100 (Customer.quickPayFeePercent) or null. */
  quickPayFeePercent: number | null;
}

/** The typed match outcomes (roadmap §4 worklist buckets). */
export type MatchOutcome =
  | "exact" // all 3 signals → REC-2 will offer mark-paid
  | "amount-mismatch" // ref+payer hit, amount differs beyond tolerance → short/over-pay exception
  | "already-paid" // all 3 but the invoice is already Paid → duplicate-evidence / ref enrichment
  | "ambiguous" // ref matches >1 load (id-reuse trap) OR payer unresolved
  | "unmatched"; // no ref hit

/** The per-signal breakdown the card renders side-by-side (OWNER REQ 2b: every card
 *  must SHOW the order-id comparison + a per-signal verdict). Purely DERIVED from the
 *  outcome + amounts — computed once here so the card is a point-in-time snapshot and
 *  never re-fetches match truth at render (respects the expire-on-drift fingerprint
 *  design). Tri-valued strings so the client renders a clear badge per signal. */
export interface MatchSignals {
  /** Did the claimed order id match a single load's number? "matched" (one load) |
   *  "none" (no load carries this ref) | "multiple" (ref matched >1 load — ambiguous). */
  ref: "matched" | "none" | "multiple";
  /** Did the payer resolve to the matched load's broker? "matched" | "mismatch"
   *  (resolved to a different broker) | "unresolved" (payer matched no broker) |
   *  "n/a" (no single load to compare against). */
  payer: "matched" | "mismatch" | "unresolved" | "n/a";
  /** How the evidence amount compares to the load gross (within the QuickPay fee
   *  tolerance): "exact" (within tolerance) | "short" | "over" | "absent" (evidence
   *  named no amount) | "n/a" (no single load / amount to compare). */
  amount: "exact" | "short" | "over" | "absent" | "n/a";
}

/** The matcher's decision for one piece of evidence. matchedFinancialsId is set only
 *  when a SINGLE load was selected (exact / amount-mismatch / already-paid). fingerprint
 *  is a stable content hash so an already-open identical card is not re-carded and a
 *  CHANGED fingerprint expires the old card (verify-agent parity). */
export interface MatchResult {
  outcome: MatchOutcome;
  /** Positive invoice settlement observation, never evidence verification or
   * permission to consume/book this remittance. Absent when not proven. */
  invoiceSettled?: true;
  evidenceId: string;
  matchedFinancialsId: string | null;
  /** The load's number (display), when a single load was matched. */
  matchedLoadNumber: string | null;
  /** The RAW order id the payer's doc claimed (echoed for the card's ref comparison —
   *  OWNER REQ 2b: the card shows this side-by-side with matchedLoadNumber). */
  claimedRef: string;
  /** The raw payer name off the remittance (card display — the payer signal context). */
  payerLabel: string;
  /** Cents on the evidence (echoed for the card + fingerprint). */
  evidenceAmountCents: number | null;
  /** The matched load's gross, cents (when a single load was matched). */
  grossRateCents: number | null;
  /** The per-signal breakdown the card renders (ref/payer/amount verdicts). */
  signals: MatchSignals;
  /** A short machine-reason for the card body + audit. */
  reason: string;
  fingerprint: string;
  /** PROPOSE-ONLY payer suggestion (recall fix F3), attached by the I/O layer AFTER this
   *  pure matcher has already decided — never read by it. The matcher's payer signal is
   *  `evidence.customerId` and nothing else, so a suggestion cannot influence payerAgrees,
   *  the outcome, or the fingerprint; it exists so an ambiguous card can carry a pre-filled
   *  "this payer is probably <customer>" a human accepts in one click. Absent on every card
   *  whose payer resolved, and on every card where 2+ customers were plausible. */
  payerSuggestion?: PayerSuggestion;
}

/**
 * Decide the match outcome for ONE piece of evidence against its ref-matched
 * candidates. Precedence + the L2 three-signal rule, all pinned here:
 *
 *  1) NO candidate (no load's normalized loadNumber equals the evidence ref) →
 *     "unmatched". (Signal 1 failed.)
 *  2) MORE THAN ONE candidate → "ambiguous" (the id-reuse / split-row trap — never
 *     auto-pick; a human disambiguates). We do NOT sum split rows into a match
 *     (roadmap L11/split-row: two evidence rows for the same ref summing to gross is
 *     ambiguous, NOT an auto-match — that summing is a human/REC-2 decision).
 *  3) EXACTLY ONE candidate → check signal 2 (payer) then signal 3 (amount):
 *     - PAYER (signal 2): the evidence's resolved customerId must equal the load's
 *       customerId. Unresolved payer (customerId null) → "ambiguous" (can't confirm
 *       the broker — the exact id-reused-across-brokers guard, L2). A payer that
 *       resolved to a DIFFERENT broker than the load's → "ambiguous" (signal 2 kills
 *       the ref hit — this is the "five broker-mismatches caught here" case).
 *     - AMOUNT (signal 3): evidence amountCents NULL → can NEVER be "exact" (two
 *       signals max) → "held" is expressed as "ambiguous" here? No — a null-amount
 *       row with ref+payer agreeing is NOT an amount disagreement and NOT ambiguous;
 *       it is a two-signal partial that a human confirms. We surface it as
 *       "amount-mismatch" ONLY when the amount is present and out of tolerance; a
 *       NULL amount yields "ambiguous" (needs a human — no third signal to book on).
 *     - With a present amount WITHIN the fee tolerance AND both other signals:
 *         · invoice already Paid → "already-paid" (duplicate evidence / ref enrich).
 *         · else → "exact".
 *     - Present amount OUT of tolerance (short/over beyond the fee) → "amount-mismatch".
 *
 * NULL-amount discipline (C-5): amountCents null never coerces to 0 and never yields
 * "exact". A ref+payer agreement with no amount is a two-signal partial → "ambiguous"
 * (a human books it in REC-2 after confirming the amount).
 */
export function matchEvidence(evidence: EvidenceForMatch, candidates: LoadCandidate[]): MatchResult {
  const evRefKey = evidence.normalizedRef || normalizeRef(evidence.claimedRef);
  const refIsVin = isVinShape(evRefKey);

  // Signal 1 — ref. Candidates are pre-filtered by the caller (by loadNumber OR — when the
  // ref is VIN-shaped — by exact VIN), but we re-confirm defensively (pure). A candidate is
  // a ref-hit when its load number normalizes to the evidence ref, OR when the evidence ref
  // is a 17-char VIN and the candidate's VIN equals it (case-insensitive) — the PR #223
  // Manheim-remittance-carries-a-VIN path. Same 3-signal discipline follows unchanged.
  const refHits = candidates.filter((c) => {
    if (evRefKey === "") return false;
    if (normalizeRef(c.loadNumber) === evRefKey) return true;
    if (refIsVin && c.vin != null && c.vin.trim().toUpperCase() === evRefKey) return true;
    return false;
  });

  if (refHits.length === 0) {
    return result("unmatched", evidence, null, "No load matches this reference.", {
      ref: "none",
      payer: "n/a",
      amount: "n/a",
    });
  }
  if (refHits.length > 1) {
    // The id-reuse / split-row trap (L2, L11): one ref, many loads → a human decides.
    return result(
      "ambiguous",
      evidence,
      null,
      `Reference matches ${refHits.length} loads — needs a human to disambiguate.`,
      { ref: "multiple", payer: "n/a", amount: "n/a" }
    );
  }

  const load = refHits[0];

  // Signal 2 — payer. Resolve BOTH sides' broker and require they agree. An
  // unresolved evidence payer, or a payer that resolved to a different broker than
  // the load's, kills the ref hit (L2: the broker-mismatch guard).
  const payerResolved = evidence.customerId != null;
  const payerAgrees =
    payerResolved && load.customerId != null && evidence.customerId === load.customerId;
  if (!payerAgrees) {
    // Distinguish "couldn't resolve the payer" from "resolved to a different broker"
    // in the reason (both → ambiguous, needs a human).
    const why = !payerResolved
      ? `Payer "${evidence.payerLabel}" did not resolve to a known broker`
      : `Payer "${evidence.payerLabel}" resolves to a different broker than the load's (${load.customerName})`;
    return resultForLoad("ambiguous", evidence, load, `${why} — needs a human.`, {
      // Ref matched a single load; the payer signal is what failed here.
      ref: "matched",
      payer: payerResolved ? "mismatch" : "unresolved",
      // Amount is still surfaced for context even though payer already blocked the match.
      amount: amountSignal(evidence.amountCents, load),
    });
  }

  // PR-7 PROVENANCE GUARDS (C-2 — enforced here, not merely drawn). These cap BEFORE the
  // amount signal because they distrust the WHOLE email's provenance, not one field: a payment
  // whose email carried a prompt-injection attempt, or whose From failed DMARC/DKIM alignment,
  // must never auto-book even when ref+payer+amount all agree. Ref+payer already matched (we're
  // past those blocks), so this is a genuine hit we deliberately hold for a human. Only demote
  // when explicitly true (legacy/unstamped rows unchanged). Injection first (a hostile email is
  // the stronger signal), then the spoofed-From auth downgrade.
  if (evidence.injectionSuspicious === true) {
    return resultForLoad(
      "ambiguous",
      evidence,
      load,
      "The source email contained a prompt-injection attempt — held for a human to read the original.",
      { ref: "matched", payer: "matched", amount: amountSignal(evidence.amountCents, load) }
    );
  }
  if (evidence.emailAuthDowngrade === true) {
    return resultForLoad(
      "ambiguous",
      evidence,
      load,
      "The sender failed email authentication (DMARC/DKIM alignment) — a possible spoofed From; held for a human.",
      { ref: "matched", payer: "matched", amount: amountSignal(evidence.amountCents, load) }
    );
  }

  if (evidence.dateImplausible === true) {
    return resultForLoad(
      "ambiguous",
      evidence,
      load,
      "The extracted payment date is implausible relative to when the evidence was received — check the original.",
      { ref: "matched", payer: "matched", amount: amountSignal(evidence.amountCents, load) }
    );
  }

  // A completed audit is independent of the email extractor's amount verdict.
  // Once the unique reference + payer identify a fully settled invoice, an
  // in-range amount is no longer a payment action. Keep the unverified evidence
  // held; do not describe it as verified or consume it. Provenance/date guards
  // above, missing amounts, mismatches, credits, and unknown balances stay open.
  if (invoiceSettlementProven(load) && amountSignal(evidence.amountCents, load) === "exact") {
    return resultForLoad(
      "already-paid", evidence, load,
      "Billing has recorded payment and the invoice balance is zero. The source evidence is retained without booking another payment.",
      { ref: "matched", payer: "matched", amount: "exact" }
    );
  }

  // PR-3 VALUE-LEVEL GUARD (C-2 — the guard's TEETH, enforced here not just drawn): an
  // amount that could NOT be grounded in the source text (verbatim guard 1) or whose blob
  // failed its stated-total cross-foot (guard 2) is stamped amountUnverified at intake. A
  // plausible fabricated number is EXACTLY what no confidence score catches, so we cap it at
  // 'ambiguous' BEFORE the amount signal runs — an ungrounded number can never satisfy the
  // amount signal into an 'exact' mark-paid (or even a real short/over-pay exception). The
  // human reads the original. Ref+payer already agreed, so this is a two-signal partial with
  // a THIRD signal we refuse to trust. Only demotes when explicitly true (legacy unchanged).
  if (evidence.amountUnverified === true) {
    return resultForLoad(
      "ambiguous",
      evidence,
      load,
      "Amount could not be verified against the source text — check the original.",
      { ref: "matched", payer: "matched", amount: amountSignal(evidence.amountCents, load) }
    );
  }

  // Signal 3 — amount. A NULL evidence amount is a two-signal partial (ref+payer) with
  // no bookable third signal → ambiguous (never "exact"; C-5 NULL discipline).
  if (evidence.amountCents == null) {
    return resultForLoad(
      "ambiguous",
      evidence,
      load,
      "Reference and payer agree, but the remittance named no amount — needs a human to confirm.",
      { ref: "matched", payer: "matched", amount: "absent" }
    );
  }

  const within = amountWithinFeeTolerance(
    evidence.amountCents,
    load.grossRateCents,
    load.quickPayFeePercent
  );
  if (!within) {
    const short = evidence.amountCents < load.grossRateCents;
    const shortOrOver = short ? "short-pay" : "over-pay";
    return resultForLoad(
      "amount-mismatch",
      evidence,
      load,
      `Amount differs beyond the fee tolerance (${shortOrOver}) — a human decides before the books move.`,
      { ref: "matched", payer: "matched", amount: short ? "short" : "over" }
    );
  }

  // All three signals agree. If the invoice is ALREADY Paid, this is duplicate
  // evidence / a reference-enrichment (not a fresh mark-paid).
  if (load.invoiceStatus === "Paid") {
    return resultForLoad(
      "already-paid",
      evidence,
      load,
      "All three signals agree, but the invoice is already Paid — duplicate evidence / reference enrichment.",
      { ref: "matched", payer: "matched", amount: "exact" }
    );
  }

  return resultForLoad("exact", evidence, load, "Reference, payer, and amount all agree.", {
    ref: "matched",
    payer: "matched",
    amount: "exact",
  });
}

/** The amount signal for a single matched load: how the evidence amount compares to
 *  the load gross within the QuickPay fee tolerance. Absent when the evidence named no
 *  amount (NULL — never 0, C-5). Pure. */
function amountSignal(evidenceAmountCents: number | null, load: LoadCandidate): MatchSignals["amount"] {
  if (evidenceAmountCents == null) return "absent";
  if (amountWithinFeeTolerance(evidenceAmountCents, load.grossRateCents, load.quickPayFeePercent)) {
    return "exact";
  }
  return evidenceAmountCents < load.grossRateCents ? "short" : "over";
}

function invoiceSettlementProven(load: LoadCandidate): boolean {
  return load.invoiceStatus === "Paid" && load.paidDate !== null &&
    load.paidAmountCents != null && load.paidAmountCents > 0 &&
    load.writeOffCents != null &&
    openBalanceCents(load.grossRateCents, load.paidAmountCents, load.writeOffCents) === 0;
}

/** Build a result with NO matched load (unmatched / multi-candidate ambiguous). */
function result(
  outcome: MatchOutcome,
  evidence: EvidenceForMatch,
  matchedLoadNumber: string | null,
  reason: string,
  signals: MatchSignals
): MatchResult {
  return {
    outcome,
    evidenceId: evidence.evidenceId,
    matchedFinancialsId: null,
    matchedLoadNumber,
    claimedRef: evidence.claimedRef,
    payerLabel: evidence.payerLabel,
    evidenceAmountCents: evidence.amountCents,
    grossRateCents: null,
    signals,
    reason,
    fingerprint: buildFingerprint(outcome, evidence, null),
  };
}

/** Build a result tied to a SINGLE matched load. */
function resultForLoad(
  outcome: MatchOutcome,
  evidence: EvidenceForMatch,
  load: LoadCandidate,
  reason: string,
  signals: MatchSignals
): MatchResult {
  return {
    outcome,
    ...(outcome === "already-paid" && invoiceSettlementProven(load)
      ? { invoiceSettled: true as const } : {}),
    evidenceId: evidence.evidenceId,
    matchedFinancialsId: load.financialsId,
    matchedLoadNumber: load.loadNumber,
    claimedRef: evidence.claimedRef,
    payerLabel: evidence.payerLabel,
    evidenceAmountCents: evidence.amountCents,
    grossRateCents: load.grossRateCents,
    signals,
    reason,
    fingerprint: buildFingerprint(outcome, evidence, load),
  };
}

/**
 * Stable content fingerprint for a match result — pins the card's staleness. It
 * folds in everything that, if it changed, means the card must be re-cut: the
 * outcome, the evidence id + its amount, and the matched load id + its gross +
 * invoice status. E.g. a load hand-marked Paid flips the outcome/fingerprint so the
 * expiry replaces the old card (verify-agent parity).
 */
function buildFingerprint(
  outcome: MatchOutcome,
  evidence: EvidenceForMatch,
  load: LoadCandidate | null
): string {
  const loadPart = load
    ? `${load.financialsId}:${load.grossRateCents}:${load.invoiceStatus}`
    : "none";
  return `recon:${outcome}:${evidence.evidenceId}:${evidence.amountCents ?? "null"}:${loadPart}`;
}

/** Payer-name → normalized key (re-exported so run.ts resolves payers identically to
 *  the matcher's implicit expectation, without re-importing normalize directly). */
export function payerKey(name: string | null | undefined): string {
  return normalizePayerName(name);
}
