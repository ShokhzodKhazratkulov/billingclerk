/**
 * Reconciliation agent (REC-1) — evidence INTAKE. The lib behind POST
 * /api/recon-agent/evidence: turn one pasted remittance blob into PaymentEvidence
 * rows, then run the match+propose sweep on the new rows — all in one request.
 *
 * Pipeline (roadmap §3 fleet-of-adapters, L1):
 *   1. dispatch the paste to the deterministic per-payer adapters (adapters/index.ts).
 *   2. if EVERY adapter returned [], fall to the OpenRouter LLM fallback (llm-extract.ts) —
 *      LLM spend, hence the caller rate-limits with the "upload" bucket.
 *   3. DEDUPE within the paste + against existing rows on (orgId, normalizedRef,
 *      amountCents, evidenceDate) — the same ref+amount+date pasted twice is the
 *      duplicate the audit warned about (roadmap L11): the second is flagged and
 *      dropped, never inserted, so it can't double-book downstream.
 *   4. RESOLVE each payer against Customer (by normalized name, withOrg) → customerId.
 *   5. INSERT the surviving rows (method "manual-paste", status seeded "unmatched").
 *   6. SWEEP (match + expire + propose) the new rows via run.ts.
 *
 * SERVER-ONLY (C-8): db/with-org + the LLM. Money is integer cents end to end; the
 * adapters already parsed dollars→cents via toCentsStrict at their boundary. REC-1
 * writes NO Financials — evidence + cards only.
 */
import "server-only";
import { dispatchAdapters } from "@/lib/recon-agent/adapters";
import { stripQuotedReply } from "@/lib/recon-agent/quoted-reply";
import { classifyNegativeDocument } from "@/lib/recon-agent/noise-classify";
import { payerLabelForDomain } from "@/lib/recon-agent/payer-domains";
import { extractWithLlm } from "@/lib/recon-agent/llm-extract";
import { intakeDrafts, AMOUNT_UNVERIFIED_KEY } from "@/lib/recon-agent/intake-drafts";
import type { IntakeRowOutcome } from "@/lib/recon-agent/intake-drafts";
import {
  RECON_TEXT_FALLBACK_RESERVATION_MS,
  reserveReconAiTime,
  type ReconAiTimeBudget,
} from "@/lib/recon-agent/document-media";
import type { OrgSession } from "@/lib/require-auth";

// Re-export the shared seam's public types/constant so existing importers of intake.ts keep
// working (the persist+sweep core, the amountUnverified flag, and the row-outcome shape now
// live in intake-drafts.ts — the ONE insert path shared by the text AND vision extractors).
export { AMOUNT_UNVERIFIED_KEY };
export type { IntakeRowOutcome };

/** The intake response — counts + per-row outcomes. Extends the shared IntakeDraftsResult with
 *  usedLlmFallback (whether the text LLM fallback fired — a text-path-only signal). */
export interface IntakeResult {
  /** Distinct evidence rows INSERTED (post-dedupe). */
  parsed: number;
  /** Rows that reached the "exact" outcome (a REC-2-bookable match). */
  matched: number;
  /** Recon cards created this request. */
  cards: number;
  /** Rows dropped as in-paste/existing duplicates. */
  deduped: number;
  /** Whether the LLM fallback was used (every adapter returned []). */
  usedLlmFallback: boolean;
  /** The deterministic adapters missed, but the invocation-wide AI budget did
   * not have enough time left to start the fallback. Callers must distinguish
   * this deferred state from a completed zero-yield extraction. */
  aiFallbackDeferred: boolean;
  /** The fallback was allowed to start but did not complete safely: the
   * provider was unavailable/invalid, or it returned partial rows that failed
   * domain validation. Callers must preserve and surface the source even when
   * valid sibling rows were retained. */
  aiFallbackUnavailable: boolean;
  rows: IntakeRowOutcome[];
}

/**
 * Parse + persist + sweep one pasted remittance blob for an org. Returns the intake
 * result. The whole thing is best-effort-safe to re-run: the dedupe pre-check makes a
 * re-paste idempotent (the second insert is dropped), and the sweep dedupes cards.
 */
export async function intakeEvidence(
  orgId: string,
  text: string,
  opts?: {
    senderDomain?: string | null;
    senderAuthenticated?: boolean;
    /** The archived source Document (the raw .eml or attachment) this blob was parsed from,
     *  stamped onto every inserted row for provenance. NULL/absent on the manual-paste path. */
    sourceDocumentId?: string | null;
    /** How this evidence ARRIVED — stamped onto PaymentEvidence.method. Defaults to
     *  "manual-paste" so the paste-intake route is unchanged; the email poller passes
     *  "email" (subject+body blob) or "email-attachment" (a CSV/PDF attachment blob). */
    method?: "email" | "email-attachment" | "manual-paste";
    /** PR-7 PROVENANCE STAMP merged onto every inserted draft's rawExtract (e.g. the email-auth
     *  verdict + injection flags the poller computed once). Threaded straight to intakeDrafts —
     *  the match-time provenance guards (run.ts) read it back and cap the row. Absent → unchanged. */
    rawExtractStamp?: Record<string, unknown> | null;
    /** PR-8 FORCE STAMP threaded straight to intakeDrafts — merged LAST, WINS over draft keys.
     *  The poller's OCR blobs pass `{ amountUnverified: true, ocrModel }` here so the OCR
     *  hallucination cap is structurally unclobberable (see intake-drafts.IntakeDraftsOpts). */
    rawExtractForce?: Record<string, unknown> | null;
    /** Optional invocation-wide provider-time budget. Gmail supplies one shared
     * object across document reads and text fallbacks; manual human intake does
     * not need this serverless batch bound. */
    aiTimeBudget?: ReconAiTimeBudget;
    /** Frozen collection instant for receipt-relative evidence-date triage. */
    receivedAt?: Date;
    /** Present only for an authenticated human paste so the shared persistence
     *  seam can write its audit receipt in the evidence transaction. */
    audit?: {
      actor: OrgSession;
      route?: string;
      ip?: string;
      userAgent?: string;
    };
  }
): Promise<IntakeResult> {
  // Provenance stamps (default to the paste-path values so the paste route is unchanged).
  const method = opts?.method ?? "manual-paste";
  const sourceDocumentId = opts?.sourceDocumentId ?? null;
  // 0) STRIP QUOTED REPLY (precision-v2) BEFORE any extraction — a payer's reply that
  //    quotes OUR OWN chase email must never be mined for evidence that is actually ours
  //    (the Roadana "#31422-09568 $525.00" fixture). Applied to every intake path (email
  //    poller + manual paste). A blob with no quote marks is returned unchanged.
  const clean = stripQuotedReply(text);

  // 1) + 2) adapters, then LLM fallback only when EVERY adapter returned [].
  let drafts = dispatchAdapters(clean);
  let usedLlmFallback = false;
  let aiFallbackIncomplete = false;
  if (drafts.length === 0) {
    // NEGATIVE-DOCUMENT veto (PR-5 — generalises the decline-notice guard to the whole family:
    // declines, void/cancellation confirmations, chargebacks/reversals, quotes/rate-cons,
    // payment-failures). The deterministic adapters already refuse these, but the LLM fallback
    // runs on ANY zero-adapter blob and can fabricate a claim from a document where NO inbound
    // money exists ("request … declined … $550", "Payment #4471 was voided", "Quote #123 for
    // $1,600"). HEADLINE-anchored (skeptic-caught): only a blob whose Subject/first line
    // announces the negative document is vetoed — a batch remittance mentioning a voided/
    // cancelled sibling mid-body still reaches the extractor (its paid lines are real money;
    // collection-first). The verdict class is not needed here (any negative → skip the LLM).
    if (classifyNegativeDocument(clean).negative) {
      return {
        parsed: 0,
        matched: 0,
        cards: 0,
        deduped: 0,
        usedLlmFallback: false,
        aiFallbackDeferred: false,
        aiFallbackUnavailable: false,
        rows: [],
      };
    }
    if (
      opts?.aiTimeBudget &&
      !reserveReconAiTime(opts.aiTimeBudget, RECON_TEXT_FALLBACK_RESERVATION_MS)
    ) {
      return {
        parsed: 0,
        matched: 0,
        cards: 0,
        deduped: 0,
        usedLlmFallback: false,
        aiFallbackDeferred: true,
        aiFallbackUnavailable: false,
        rows: [],
      };
    }
    const extraction = await extractWithLlm(clean);
    if (extraction.status === "unavailable") {
      return {
        parsed: 0,
        matched: 0,
        cards: 0,
        deduped: 0,
        usedLlmFallback: false,
        aiFallbackDeferred: false,
        aiFallbackUnavailable: true,
        rows: [],
      };
    }
    drafts = extraction.drafts;
    usedLlmFallback = true;
    aiFallbackIncomplete = extraction.status === "partial";
  }

  // SENDER-DOMAIN PAYER FALLBACK (precision-v2): when an extractor produced a row with NO
  // usable payer (blank or the free-text "Unknown Payer" placeholder), back-fill the label
  // from the sending domain via the EXPLICIT allowlist (payer-domains.ts) — never a guess.
  // This fixes live "Unknown Payer" rows (e.g. a plain acertusdelivers.com reply) so signal-2
  // can resolve them. Only touches empty/unknown labels; a real adapter payer is preserved.
  //
  // SPOOF GUARD (finding 1): the From header the domain is derived from is SPOOFABLE (see
  // gmail-message-intake.senderDomain). On the email path, back-filling the payer from a domain the
  // sender merely CLAIMS lets a spoofed "billing@montway.com" satisfy the payer signal on the
  // one card type that books money (an otherwise payer-unresolved remittance → "exact" mark-
  // paid card). So the fallback fires ONLY when the sender was AUTHENTICATED (dkim or spf =
  // pass — the caller sets senderAuthenticated). The manual-paste route never supplies a
  // senderDomain, so it is unaffected. An unauthenticated domain contributes NO payer signal.
  const domainPayer = opts?.senderAuthenticated ? payerLabelForDomain(opts?.senderDomain) : null;
  if (domainPayer) {
    drafts = drafts.map((d) =>
      !d.payerLabel || d.payerLabel.trim() === "" || d.payerLabel === "Unknown Payer"
        ? { ...d, payerLabel: domainPayer }
        : d
    );
  }

  if (drafts.length === 0) {
    return {
      parsed: 0,
      matched: 0,
      cards: 0,
      deduped: 0,
      usedLlmFallback,
      aiFallbackDeferred: false,
      aiFallbackUnavailable: aiFallbackIncomplete,
      rows: [],
    };
  }

  // 3)–6) persist + sweep via the SHARED seam (intake-drafts.ts). The value-level amount guards
  // (guard 1 verbatim + guard 2 line-sum) run INSIDE the seam against `clean` (the cleaned,
  // post-stripQuotedReply blob text the extractors saw) — passed as blobText so guard 1 grounds
  // each amount against the real source. Dedupe (in-blob + against stored rows), payer
  // resolution, the savepoint-guarded insert, and the match sweep all live there too, so the
  // text path and the vision path share one identical insert law. usedLlmFallback is layered on
  // top (a text-path-only signal the seam doesn't know about).
  const result = await intakeDrafts(orgId, drafts, {
    sourceDocumentId,
    method,
    blobText: clean,
    rawExtractStamp: opts?.rawExtractStamp,
    rawExtractForce: opts?.rawExtractForce,
    receivedAt: opts?.receivedAt,
    audit: opts?.audit,
  });
  return {
    ...result,
    usedLlmFallback,
    aiFallbackDeferred: false,
    aiFallbackUnavailable: aiFallbackIncomplete,
  };
}
