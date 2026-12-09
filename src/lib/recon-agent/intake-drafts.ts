/**
 * Reconciliation agent — the shared DRAFT → dedupe → resolve → insert → sweep SEAM.
 *
 * intake.ts (the paste + email-text path) EXTRACTS drafts (adapters → LLM text fallback →
 * domain-payer fallback → the value-level amount guards) and then calls intakeDrafts() to
 * persist + sweep them. Gmail's scanned-document caller also produces drafts from
 * Gemini-transcribed pixels and calls the SAME intakeDrafts() so an AI-read draft gets the IDENTICAL
 * dedupe (on (ref, amount, date), in-blob + against stored rows), payer resolution, the
 * savepoint-guarded insert (the P2002 double-fetch-race backstop), and the match sweep. One
 * insert path, one dedupe law, whatever the extractor.
 *
 * WHY A SEPARATE MODULE: extracting this core out of intake.ts (a) lets the vision path reuse
 * the exact insert/dedupe/sweep without duplicating the savepoint/idempotency logic, and
 * (b) is where AMOUNT_UNVERIFIED_KEY lives. The scanned-document caller force-stamps
 * every AI-read amount as unverified after the normal text guards, so no OCR amount can
 * auto-book even when its transcription happens to look self-consistent.
 *
 * SERVER-ONLY (C-8): db/with-org. Money is integer cents end to end.
 */
import "server-only";
import { withOrg } from "@/lib/with-org";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { normalizeRef, normalizePayerName } from "@/lib/recon-agent/normalize";
import { loadPayerResolution } from "@/lib/recon-agent/payer-alias-store";
import type { EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { amountAppearsVerbatim } from "@/lib/recon-agent/verbatim-amount";
import { readStatedTotalCents, lineSumMismatch } from "@/lib/recon-agent/line-sum";
import { sweepEvidence, EVIDENCE_STATUS } from "@/lib/recon-agent/run";
import type { MatchOutcome } from "@/lib/recon-agent/match";
import { logAction } from "@/lib/audit";
import type { OrgSession } from "@/lib/require-auth";
import { AMOUNT_UNVERIFIED_KEY } from "@/lib/recon-agent/intake-contract";
import { applyDatePlausibility } from "@/lib/recon-agent/date-plausibility";

export { AMOUNT_UNVERIFIED_KEY } from "@/lib/recon-agent/intake-contract";

/** One row's outcome in the intake response (for the paste UI + the poller counts). */
export interface IntakeRowOutcome {
  evidenceId: string;
  payerLabel: string;
  claimedRef: string;
  amountCents: number | null;
  outcome: MatchOutcome;
  matchedLoadNumber: string | null;
}

/** The result of persisting + sweeping a set of drafts — counts + per-row outcomes. */
export interface IntakeDraftsResult {
  /** Distinct evidence rows INSERTED (post-dedupe). */
  parsed: number;
  /** Rows that reached the "exact" outcome (a REC-2-bookable match). */
  matched: number;
  /** Recon cards created this call. */
  cards: number;
  /** Rows dropped as in-blob/existing duplicates (or empty-ref). */
  deduped: number;
  rows: IntakeRowOutcome[];
}

/** The rawExtract flag a draft carries when its amount FAILED value-level grounding (verbatim
 *  or line-sum) or came from an AI-read scanned document. match.ts
 *  caps such a row at 'ambiguous' — it can never book. Legacy rows (no flag / undefined) are
 *  treated as verified; the flag only DEMOTES when explicitly === true, so the existing queue
 *  is never broken. */
/** The provenance stamps + guard toggle a caller threads through the seam. */
export interface IntakeDraftsOpts {
  /** The archived source Document (the raw .eml or attachment) these drafts were parsed from,
   *  stamped onto every inserted row. NULL/absent on the manual-paste path. */
  sourceDocumentId?: string | null;
  /** How this evidence ARRIVED — stamped onto PaymentEvidence.method. */
  method?: "email" | "email-attachment" | "manual-paste";
  /** The cleaned source TEXT the extractors saw (post stripQuotedReply). Present for the
   *  text/paste path → the verbatim amount guard (guard 1) grounds each amount against it.
   *  ABSENT (null/undefined) only when a caller truly has no readable text. */
  blobText?: string | null;
  /** PR-7 PROVENANCE STAMP: extra rawExtract fields merged onto EVERY draft inserted this call
   *  (e.g. `{ emailAuth, injectionFlags }`). Computed ONCE per email by the poller and threaded
   *  here so the match-time provenance guards (readEmailAuthDowngrade / readInjectionSuspicious in
   *  run.ts) read them back and cap the row (C-2). A draft's OWN rawExtract keys win on collision
   *  (the draft's amountUnverified etc. is never clobbered). ABSENT on the manual-paste route with
   *  no injection scan → drafts unchanged. Merge is SHALLOW (these are flat metadata values). */
  rawExtractStamp?: Record<string, unknown> | null;
  /** PR-8 FORCE STAMP (the OCR hallucination cap made structurally unclobberable): rawExtract
   *  fields merged LAST — they WIN over a draft's own keys, the exact opposite of rawExtractStamp.
   *  The scanned-document path threads `{ amountUnverified: true, ocrModel }` here so the unconditional cap on
   *  an OCR-origin draft can NEVER be defeated by a draft-side key (skeptic A1: with draft-keys-win
   *  semantics, a future extractor emitting amountUnverified:false would silently un-cap OCR money).
   *  Use ONLY for invariants that must hold regardless of what the extractor produced — the PR-7
   *  provenance stamp stays draft-keys-win (correct there: a draft's own guard verdicts are truth).
   *  ABSENT → no effect. Merge is SHALLOW. */
  rawExtractForce?: Record<string, unknown> | null;
  /** Frozen collection instant for receipt-relative date plausibility. */
  receivedAt?: Date;
  /** Human receipt for the manual operator-paste path. Automated email/OCR
   *  callers omit it and retain their existing system-level instrumentation. */
  audit?: {
    actor: OrgSession;
    route?: string;
    ip?: string;
    userAgent?: string;
  };
}

/** A dedupe key over the identity fields the audit uses (roadmap L11 dedupe). A NULL amount/date
 *  participates as a literal "null" token so two no-amount rows for the same ref still dedupe. */
function dedupeKey(normalizedRef: string, amountCents: number | null, evidenceDate: string | null): string {
  return `${normalizedRef}|${amountCents ?? "null"}|${evidenceDate ?? "null"}`;
}

/**
 * Run the value-level amount guards over one blob's drafts and stamp
 * rawExtract.amountUnverified=true on every draft whose amount could not be grounded
 * (COLLECTION-FIRST: never drop — demote at match time). PURE.
 *
 *  Guard 1 (verbatim): a draft with a non-null amount whose value does NOT appear literally in
 *    blobText → unverified. Skipped only when there is no readable text.
 *  Guard 2 (line-sum): if this blob carries a STATED total (rawExtract.statedTotalCents) and the
 *    sum of the drafts' line amounts != that total → EVERY draft from the blob is unverified. Runs
 *    regardless of blobText.
 */
export function applyAmountGuards(drafts: EvidenceDraft[], blobText: string | null | undefined): EvidenceDraft[] {
  if (drafts.length === 0) return drafts;

  // Guard 2 first: does this blob's line sum cross-foot against a stated total? A mismatch taints
  // EVERY row of the blob (we can't tell which line was mis-mapped).
  const blobTainted = lineSumMismatch(
    drafts.map((d) => ({
      amountCents: d.amountCents,
      statedTotalCents: readStatedTotalCents(d.rawExtract),
    }))
  );
  const canGroundVerbatim = typeof blobText === "string" && blobText.length > 0;

  return drafts.map((d) => {
    // Guard 1: a present amount must appear verbatim in the source text — ONLY when we HAVE source
    // text. When no blobText exists, guard 1 is skipped entirely.
    const g1Fails =
      canGroundVerbatim && d.amountCents != null && !amountAppearsVerbatim(d.amountCents, blobText as string);
    if (!blobTainted && !g1Fails) return d; // grounded (or not groundable here) → untouched
    return { ...d, rawExtract: { ...d.rawExtract, [AMOUNT_UNVERIFIED_KEY]: true } };
  });
}

/**
 * Persist + sweep a set of already-extracted drafts for an org. Applies the SAME dedupe (in-blob
 * + against stored rows on (ref, amount, date)), payer resolution, savepoint-guarded insert, and
 * match sweep the paste path uses. Returns counts + per-row outcomes. Best-effort-safe to re-run:
 * the dedupe pre-check + the identity-unique index make a re-submit idempotent.
 *
 * The verbatim + line-sum amount guards run here (via applyAmountGuards) so BOTH the text path
 * (blobText supplied) and the vision path (blobText absent → guard 1 skipped, the double-read flag
 * already on the draft) flow through the one choke point.
 */
export async function intakeDrafts(
  orgId: string,
  draftsIn: EvidenceDraft[],
  opts?: IntakeDraftsOpts
): Promise<IntakeDraftsResult> {
  const method = opts?.method ?? "manual-paste";
  const sourceDocumentId = opts?.sourceDocumentId ?? null;

  const empty: IntakeDraftsResult = { parsed: 0, matched: 0, cards: 0, deduped: 0, rows: [] };
  if (draftsIn.length === 0) return empty;

  // VALUE-LEVEL AMOUNT GUARDS (PR-3). ~68% of financial-extraction errors are numeric
  // HALLUCINATIONS. This is the ONE choke point every extractor flows through. COLLECTION-FIRST:
  // a failing row is stamped amountUnverified=true and inserted (never dropped); the matcher caps
  // an unverified row at 'ambiguous'. Verified rows untouched.
  const guarded = applyAmountGuards(draftsIn, opts?.blobText);
  const dateTriaged = applyDatePlausibility(guarded, opts?.receivedAt ?? new Date());

  // PR-7 PROVENANCE STAMP: merge the per-email verdict fields (emailAuth / injectionFlags) the
  // poller computed ONCE onto every draft's rawExtract. The DRAFT's own keys WIN on collision (a
  // draft's amountUnverified/statedTotalCents is never clobbered by the stamp). The stamp is the
  // same for every draft of one email, so match-time reads (readEmailAuthDowngrade /
  // readInjectionSuspicious) see it on each inserted row. No stamp → drafts unchanged.
  //
  // PR-8 FORCE STAMP: rawExtractForce merges LAST — it wins over draft keys (the inverse law).
  // The OCR path forces { amountUnverified: true, ocrModel } so the hallucination cap on OCR-origin
  // drafts is structurally unclobberable (skeptic A1): even a draft whose own rawExtract carried
  // amountUnverified:false reads back true at match time. Order: stamp → draft → force.
  const stamp = opts?.rawExtractStamp;
  const force = opts?.rawExtractForce;
  const hasStamp = stamp != null && Object.keys(stamp).length > 0;
  const hasForce = force != null && Object.keys(force).length > 0;
  const drafts =
    hasStamp || hasForce
      ? dateTriaged.map((d) => ({
          ...d,
          rawExtract: { ...(hasStamp ? stamp : {}), ...d.rawExtract, ...(hasForce ? force : {}) },
        }))
      : dateTriaged;

  // Pre-compute normalized ref per draft (the match key + dedupe key + stored column).
  const withRefs = drafts.map((d) => ({ draft: d, normalizedRef: normalizeRef(d.claimedRef) }));

  // DEDUPE: drop empty-ref rows (unmatchable) and rows that collide on the identity key — WITHIN
  // this blob and against already-stored rows.
  const seenInBlob = new Set<string>();
  const candidates: { draft: EvidenceDraft; normalizedRef: string; key: string }[] = [];
  let deduped = 0;
  for (const { draft, normalizedRef: nref } of withRefs) {
    if (nref === "") {
      deduped += 1; // no usable ref → can't match or dedupe; drop with a count
      continue;
    }
    const key = dedupeKey(nref, draft.amountCents, draft.evidenceDate);
    if (seenInBlob.has(key)) {
      deduped += 1; // same ref+amount+date twice (roadmap L11) → drop the 2nd
      continue;
    }
    seenInBlob.add(key);
    candidates.push({ draft, normalizedRef: nref, key });
  }

  if (candidates.length === 0) return { ...empty, deduped };

  // RESOLVE payers + INSERT surviving rows (drop rows that collide with an ALREADY-STORED
  // identity key — the re-submit idempotency). One withOrg tx.
  const inserted = await withOrg(orgId, async (tx) => {
    // Payer resolution = customer names + the org's LEARNED aliases, via the ONE shared
    // helper the matcher uses (recall fix F3). This customerId is retained as an INTAKE-TIME
    // audit snapshot only; match/decide always re-resolve payerLabel against current Customers
    // + aliases so a later namespace change cannot turn frozen derived data into authority.
    const { byNameKey: customerByNameKey } = await loadPayerResolution(tx, orgId);

    const refs = Array.from(new Set(candidates.map((c) => c.normalizedRef)));
    const existing = await tx.paymentEvidence.findMany({
      where: { orgId, normalizedRef: { in: refs } },
      select: { normalizedRef: true, amountCents: true, evidenceDate: true },
    });
    const existingKeys = new Set(
      existing.map((e) =>
        dedupeKey(e.normalizedRef, e.amountCents, e.evidenceDate ? e.evidenceDate.toISOString().slice(0, 10) : null)
      )
    );

    const rows: { id: string; payerLabel: string; claimedRef: string; amountCents: number | null }[] = [];
    let localDeduped = 0;
    for (const { draft, normalizedRef: nref, key } of candidates) {
      if (existingKeys.has(key)) {
        localDeduped += 1; // already stored (re-submit) → skip
        continue;
      }
      const customerId = customerByNameKey.get(normalizePayerName(draft.payerLabel)) ?? null;
      // Savepoint-wrap the insert so a concurrent fire that committed the SAME identity tuple
      // between our findMany pre-check and here (the double-fetch race) hits the identity-unique
      // index → P2002, which we ROLL BACK to the savepoint and treat as an already-stored dup.
      await tx.$executeRaw`SAVEPOINT evidence_insert`;
      try {
        const created = await tx.paymentEvidence.create({
          data: {
            orgId,
            customerId,
            payerLabel: draft.payerLabel,
            claimedRef: draft.claimedRef,
            normalizedRef: nref,
            amountCents: draft.amountCents, // integer cents or null (NEVER 0 — C-5)
            evidenceDate: draft.evidenceDate ? new Date(`${draft.evidenceDate}T00:00:00.000Z`) : null,
            method, // "email" | "email-attachment" (poller) | "manual-paste" (default; paste route)
            sourceDocumentId, // the archived .eml/attachment Document, or null (paste path)
            rawExtract: draft.rawExtract as object,
            parsedBy: draft.parsedBy,
            status: EVIDENCE_STATUS.unmatched, // seeded; the sweep reflects the real status
          },
          select: { id: true, payerLabel: true, claimedRef: true, amountCents: true },
        });
        rows.push(created);
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT evidence_insert`;
        localDeduped += 1; // a concurrent fire already stored this identity → dedupe
      }
    }

    if (opts?.audit && rows.length > 0) {
      // Summary receipt, not a second remittance store: database ids + counts
      // only. Never log the pasted text, payer/ref, amounts, rawExtract, source
      // document contents, or model output.
      await logAction(
        opts.audit.actor,
        {
          action: "reconEvidence.intake",
          entityType: "PaymentEvidence",
          entityId: rows[0].id,
          changes: {
            after: {
              evidenceIds: rows.map((row) => row.id),
              rowsCreated: rows.length,
              rowsDeduped: localDeduped,
              method,
              sourceDocumentAttached: sourceDocumentId !== null,
            },
          },
          route: opts.audit.route,
          ip: opts.audit.ip,
          userAgent: opts.audit.userAgent,
        },
        tx
      );
    }
    return { rows, localDeduped };
  });

  deduped += inserted.localDeduped;

  if (inserted.rows.length === 0) return { ...empty, deduped };

  // SWEEP the new rows (match → expire → propose).
  const { results, created } = await sweepEvidence(
    orgId,
    inserted.rows.map((r) => r.id)
  );
  const resultById = new Map(results.map((r) => [r.evidenceId, r]));

  const rows: IntakeRowOutcome[] = inserted.rows.map((r) => {
    const res = resultById.get(r.id);
    return {
      evidenceId: r.id,
      payerLabel: r.payerLabel,
      claimedRef: r.claimedRef,
      amountCents: r.amountCents,
      outcome: res?.outcome ?? "unmatched",
      matchedLoadNumber: res?.matchedLoadNumber ?? null,
    };
  });

  return {
    parsed: inserted.rows.length,
    matched: results.filter((r) => r.outcome === "exact").length,
    cards: created,
    deduped,
    rows,
  };
}
