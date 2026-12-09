/**
 * Reconciliation agent (REC-1) — the cron/run stage + shared match+propose sweep.
 * Orchestrates ONE org's recon pass, mirroring verify-agent/run.ts EXACTLY in shape:
 *   (a) GATHER — for a set of PaymentEvidence rows, load each's ref-matched candidates
 *       (by (orgId, normalizedRef)) + resolve payers, then run the PURE matcher.
 *   (b) EXPIRE stale open recon cards FIRST (a load hand-marked Paid since the card
 *       was cut flips the outcome/fingerprint → the old card expires), per-card guarded.
 *   (c) PROPOSE ONE open card per actionable (evidenceId) whose live outcome has no already-open
 *       card with the same fingerprint — savepoint-wrapped against the partial-unique.
 *   (d) reflect each evidence row's status (matched/unmatched/held) from its outcome.
 *
 * SERVER-ONLY: db/with-org. Never import from a client bundle (C-8).
 *
 * DOCTRINE (locked, roadmap §5): REC-1 writes NO Financials fields, EVER. A card
 * proposes; REC-2 executes. Amount disagreements + reversals are permanently human.
 * The decision logic is PURE (match.ts) — this file only does the RLS-governed I/O +
 * the guarded card lifecycle.
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import { withOrg } from "@/lib/with-org";
import { logAction, systemActor } from "@/lib/audit";
import { captureError } from "@/lib/observe";
import type { MatchOutcome, MatchResult } from "@/lib/recon-agent/match";
import { computeMatches } from "@/lib/recon-agent/match-boundary";
import { settlePaidReconCards } from "@/lib/recon-agent/settled-cards";
import {
  boundedAgentRunErrorCode,
  finishAgentRun,
  startAgentRun,
  type AgentRunTrigger,
} from "@/lib/inbox/agent-run";
import { upsertInboxItem, resolveStaleInboxItems } from "@/lib/inbox/producers";
import { inboxDedupeKey, type InboxItemKind } from "@/lib/inbox/contract";
import { inboxProposalHash } from "@/lib/inbox/fingerprint";
import { expireNoiseCards, expireRefetchedNoiseCards } from "@/lib/recon-agent/noise-cleanup";
import {
  RECON_AGENT,
  RECON_SOURCE_AGENT,
  RECON_EVIDENCE_SOURCE_TYPE,
  RECON_MESSAGE_SOURCE_TYPE,
  RECON_ENTITY_TYPE,
  RECON_OPEN_STATUS,
  RECON_STATUS_EXPIRED,
  RECON_STATUS_APPROVED,
  RECON_STATUS_ACKNOWLEDGED,
  RECON_STATUS_DISMISSED,
  EVIDENCE_STATUS,
  RECON_ACTION_TYPE,
  RECON_ACTION_TYPES,
  RECON_NEEDS_REVIEW_ACTION,
  RECON_DOCUMENT_ENTITY_TYPE,
  actionTypeFor,
  reconPriorityTierOverride,
  readFingerprint,
} from "@/lib/recon-agent/constants";
import {
  archiveSourceUnavailableEvidence,
  findActiveSourceUnavailableEvidenceIds,
} from "@/lib/recon-agent/source-unavailable";

export {
  computeMatches,
  computeMatchesInTx,
  readAmountUnverified,
  readEmailAuthDowngrade,
  readInjectionSuspicious,
} from "@/lib/recon-agent/match-boundary";

/** Hard aggregate ceiling for the best-effort OpenRouter tail of any one run. */
export const RECON_ADJUDICATION_MAX_WALL_MS = 25_000;

/** Clamp every caller—legacy route included—to the agent's own mandatory cap. */
export function reconAdjudicationDeadline(
  nowMs: number,
  requestedDeadlineAt?: number
): number {
  const internalDeadlineAt = nowMs + RECON_ADJUDICATION_MAX_WALL_MS;
  return Math.min(requestedDeadlineAt ?? internalDeadlineAt, internalDeadlineAt);
}

/** The agent's identity constants + `actionTypeFor`/`readFingerprint` live in the
 *  PURE `./constants.ts` so the Needs Attention recon handlers can import them
 *  without dragging this module's `db`/`with-org` graph in (and without the
 *  registry↔run cycle that would create — see constants.ts's docstring).
 *  Re-exported here so every existing importer of `@/lib/recon-agent/run` is
 *  unchanged. */
export {
  RECON_AGENT,
  RECON_SOURCE_AGENT,
  RECON_EVIDENCE_SOURCE_TYPE,
  RECON_MESSAGE_SOURCE_TYPE,
  RECON_ENTITY_TYPE,
  RECON_OPEN_STATUS,
  RECON_STATUS_EXPIRED,
  RECON_STATUS_APPROVED,
  RECON_STATUS_ACKNOWLEDGED,
  RECON_STATUS_DISMISSED,
  EVIDENCE_STATUS,
  RECON_ACTION_TYPE,
  RECON_ACTION_TYPES,
  RECON_NEEDS_REVIEW_ACTION,
  RECON_DOCUMENT_ENTITY_TYPE,
  actionTypeFor,
  readFingerprint,
};

/** An outcome's status for the PaymentEvidence row: exact → matched; unmatched →
 *  unmatched; everything needing a human (amount-mismatch / already-paid / ambiguous)
 *  → held. "consumed" is a REC-2-only terminal (a book), never set here. */
function evidenceStatusFor(outcome: MatchOutcome): string {
  if (outcome === "exact") return EVIDENCE_STATUS.matched;
  if (outcome === "unmatched") return EVIDENCE_STATUS.unmatched;
  return EVIDENCE_STATUS.held;
}

/** One org's recon-agent run result. */
export interface ReconAgentRunResult {
  orgId: string;
  matched: number;
  expired: number;
  created: number;
  /** Legacy source-less audit rows removed from active payment work this run. */
  sourceUnavailable: number;
  /** Open cards safely resolved after those rows were archived. */
  sourceUnavailableClosed: number;
  /** Cards held by a live command and deliberately left for command reconciliation. */
  sourceUnavailableDeferred: number;
  /** Open needs-review cards the noise self-cleanup expired this run (PR #223). */
  noiseExpired: number;
  /** Open needs-review cards expired by the R2 RE-FETCH cleanup (precision-v2): the stored
   *  .eml was re-parsed and no longer cards under today's tightened rules. */
  refetchExpired: number;
  /** AI suggestions the adjudicator wrote onto open unmatched/ambiguous cards this run.
   *  0 when OpenRouter is unconfigured (dormant) or no valid suggestion was produced. */
  aiSuggested: number;
  /** Provider and row-processing failures isolated by the AI adjudicator. Valid model
   *  declines, validation drops, and an unconfigured provider do not increment this. */
  aiFailures: number;
  openTotal: number;
}

/** The expiry reason stamped in a reclassified-noise card's payload — distinct from the
 *  D-2026-0709-3 drift expiry so the audit can tell a self-cleanup from a match-drift. */
export const RECON_NOISE_EXPIRE_REASON = "reclassified-noise";

/** The expiry reason stamped when the R2 RE-FETCH cleanup re-parses a stored .eml and it no
 *  longer cards under today's tightened rules (precision-v2). Distinct from the subject-only
 *  reclassified-noise reason so the audit can tell a full-content re-judgment apart. */
export const RECON_REFETCH_EXPIRE_REASON = "noise-rules-tightened";

/**
 * The shared match+propose sweep for a SET of evidence ids within one org. Used by
 * BOTH the intake route (the just-inserted rows) and the cron (unmatched+held rows).
 * Reflects each evidence row's status, expires stale cards, and proposes fresh ones.
 * Returns per-evidence outcomes (for the intake response) + counts.
 */
export async function sweepEvidence(
  orgId: string,
  evidenceIds: string[],
  now: Date = new Date()
): Promise<{
  results: MatchResult[];
  expired: number;
  created: number;
  sourceUnavailable: number;
  sourceUnavailableClosed: number;
  sourceUnavailableDeferred: number;
}> {
  if (evidenceIds.length === 0) {
    return {
      results: [],
      expired: 0,
      created: 0,
      sourceUnavailable: 0,
      sourceUnavailableClosed: 0,
      sourceUnavailableDeferred: 0,
    };
  }

  // Provenance is an eligibility boundary, not an AI confidence feature. Clear
  // the retired class before matching so it cannot be re-proposed in this pass.
  const unavailable = await archiveSourceUnavailableEvidence(orgId, evidenceIds, now);
  const unavailableIds = new Set(unavailable.evidenceIds);
  const matchableIds = evidenceIds.filter((id) => !unavailableIds.has(id));

  // 1) GATHER — read the evidence rows + resolve payers + load ref-matched candidates,
  //    then run the PURE matcher. One withOrg tx (RLS-governed).
  const results = await computeMatches(orgId, matchableIds);

  // 2) Reflect each evidence row's status from its outcome (matched/unmatched/held).
  //    NEVER touches Financials — evidence status only (REC-1 writes no money).
  await withOrg(orgId, async (tx) => {
    for (const r of results) {
      await tx.paymentEvidence.updateMany({
        where: { orgId, id: r.evidenceId },
        data: {
          status: evidenceStatusFor(r.outcome),
          matchedFinancialsId: r.matchedFinancialsId,
        },
      });
    }
  });

  // 3) Positively settled invoices leave payment work without consuming evidence.
  // Re-observe their close under locks; defer Processing cards to their commands.
  // Other changed findings keep the existing expire/re-propose lifecycle.
  const actionable = results.filter((result) => !result.invoiceSettled);
  const expired = await settlePaidReconCards(orgId, results, now) +
    await expireStaleCards(orgId, actionable, now);

  // 4) PROPOSE one open card per evidence outcome (savepoint + partial-unique).
  const created = await proposeCards(orgId, actionable, now);

  return {
    results,
    expired,
    created,
    sourceUnavailable: unavailable.archived,
    sourceUnavailableClosed: unavailable.cardsClosed,
    sourceUnavailableDeferred: unavailable.cardsDeferred,
  };
}

/**
 * Run the recon pass for one org over its OPEN evidence (status unmatched|held) PLUS
 * any evidence still carrying an OPEN recon card (whatever its status — see the
 * staleness note below). The cron entry point: a load whose id got fixed yesterday
 * matches today (roadmap open item — turn one-time parsers into a standing pipeline).
 * Consumed rows and card-less matched rows are settled and not re-swept.
 *
 * AgentRun TELEMETRY (Phase 2C, plan §6.3 / line 1227) brackets the whole pass — verify
 * agent's `runVerifyAgent` parity: a `Running` row at entry, flipped to `Succeeded`/
 * `Failed` at exit. It lives OUTSIDE the per-card transactions on purpose (a run must be
 * observed even when its cards fail) and is fail-open (a telemetry write failure can
 * never be the reason a recon pass does not happen).
 *
 * @param orgId the tenant
 * @param trigger which path started this run (health windows differ per plan §6.3) —
 *   the cron GET passes the default "cron"; the Run-now POST passes "manual".
 */
export async function runReconAgent(
  orgId: string,
  trigger: AgentRunTrigger = "cron",
  options: { readonly adjudicationDeadlineAt?: number } = {},
): Promise<ReconAgentRunResult> {
  const adjudicationDeadlineAt = reconAdjudicationDeadline(
    Date.now(),
    options.adjudicationDeadlineAt
  );
  // ONE frozen instant for the whole pass — every projection write below (across every
  // helper this function calls) uses it, so no two rows in one run can disagree about
  // when it happened.
  const now = new Date();
  const runId = await startAgentRun({ orgId, agent: RECON_AGENT, trigger, now });

  try {
    const [openEvidence, legacyWithoutSourceIds] = await Promise.all([
      withOrg(orgId, (tx) =>
        tx.paymentEvidence.findMany({
          // Positive selection (C-1): re-sweep only the rows still needing resolution.
          where: { orgId, status: { in: [EVIDENCE_STATUS.unmatched, EVIDENCE_STATUS.held] } },
          select: { id: true },
        })
      ),
      findActiveSourceUnavailableEvidenceIds(orgId),
    ]);
    // D-2026-0709-3 (stored-derivative staleness): an "exact" outcome flips its evidence
    // to status "matched", which the positive selection above deliberately settles — but
    // its OPEN recon_mark_paid card is a frozen derivative of MUTABLE Financials. A load
    // hand-marked Paid after the card was cut only surfaces on a re-derive, and only the
    // sweep can expire the stale card (REC-1 has no decide-time guard — that lands in
    // REC-2). So ALSO re-sweep every evidence id that still carries an OPEN recon card;
    // the re-derive flips exact → already-paid. A proven zero balance retires the
    // payment Decision; incomplete legacy Paid records still need review. Held
    // evidence stays eligible so a later receipt reversal restores payment work.
    const openCarded = await withOrg(orgId, (tx) =>
      tx.inboxItem.findMany({
        where: {
          orgId,
          sourceAgent: RECON_SOURCE_AGENT,
          sourceType: RECON_EVIDENCE_SOURCE_TYPE,
          // Every non-terminal state HOLDS the card's dedupe slot, so every one
          // of them must be re-swept. `state` is NOT NULL (`String @default
          // ("Open")`), so the negation cannot silently drop rows (C-1).
          state: { not: "Resolved" }, // prisma-not-ok: InboxItem.state is NOT NULL
        },
        select: { sourceId: true },
      })
    );
    const sweepIds = Array.from(
      new Set([
        ...openEvidence.map((e) => e.id),
        ...legacyWithoutSourceIds,
        ...openCarded.map((c) => c.sourceId),
      ])
    );
    const {
      results,
      expired,
      created,
      sourceUnavailable,
      sourceUnavailableClosed,
      sourceUnavailableDeferred,
    } = await sweepEvidence(orgId, sweepIds, now);
    const matched = results.filter((r) => r.outcome === "exact").length;

    // NOISE SELF-CLEANUP (PR #223): re-run the NEW intent classifier over every OPEN
    // needs-review card's stored from/subject and expire the ones that now classify as
    // noise. This clears the ~50 junk cards the first live sweep produced (OTP codes, load
    // offers, status updates, marketing) on the next cron — no manual dismissal. Distinct
    // reason "reclassified-noise" so the audit separates a self-cleanup from a match drift.
    const noiseExpired = await expireNoiseCards(orgId, now);

    // R2 RE-FETCH self-cleanup (precision-v2): for OPEN needs-review cards, re-fetch the
    // stored .eml from R2 (payload.documentId) and re-run the CURRENT relevance + strong-signal
    // card-bar over the FULL email content (not just subject). A card that no longer cards is
    // expired ('noise-rules-tightened'). Capped, oldest-first. On ANY fetch/parse failure the
    // card is LEFT UNTOUCHED (never expire on error). Isolated — a failure never fails the sweep.
    let refetchExpired = 0;
    try {
      refetchExpired = await expireRefetchedNoiseCards(orgId, now);
    } catch (e) {
      captureError(e, { scope: "recon-agent.run.refetchCleanup", extra: { orgId } });
    }

    // AI ADJUDICATOR (owner directive 2026-07-10): after matching + expiry, every fresh
    // OPEN unmatched/ambiguous card gets an OpenRouter suggestion pass (display-only; AI
    // never matches/books/changes status — match.ts stays the only authority). ISOLATED:
    // a failure here NEVER fails the sweep (best-effort tail work). Dynamic import so the
    // llm-adjudicate ↔ run constant cycle can't perturb module init order. Dormant when
    // the OpenRouter key is absent (returns 0).
    let aiSuggested = 0;
    let aiFailures = 0;
    try {
      const { adjudicateUnmatched } = await import("@/lib/recon-agent/llm-adjudicate");
      const adj = await adjudicateUnmatched(orgId, undefined, {
        deadlineAt: adjudicationDeadlineAt,
      });
      aiSuggested = adj.suggested;
      aiFailures = adj.failures;
    } catch (e) {
      captureError(e, { scope: "recon-agent.run.adjudicate", extra: { orgId } });
      aiFailures = 1;
    }

    const openTotal = await withOrg(orgId, (tx) =>
      tx.inboxItem.count({
        where: {
          orgId,
          sourceAgent: RECON_SOURCE_AGENT,
          state: { not: "Resolved" }, // prisma-not-ok: InboxItem.state is NOT NULL
        },
      })
    );

    if (
      expired > 0 ||
      created > 0 ||
      sourceUnavailable > 0 ||
      sourceUnavailableClosed > 0 ||
      sourceUnavailableDeferred > 0 ||
      noiseExpired > 0 ||
      refetchExpired > 0 ||
      aiSuggested > 0 ||
      aiFailures > 0
    ) {
      await withOrg(orgId, (tx) =>
        logAction(
          systemActor(orgId, "recon-agent"),
          {
            action: "recon_agent.run",
            entityType: "Organization",
            entityId: orgId,
            changes: {
              after: {
                matched,
                expired,
                created,
                sourceUnavailable,
                sourceUnavailableClosed,
                sourceUnavailableDeferred,
                noiseExpired,
                refetchExpired,
                aiSuggested,
                aiFailures,
                openTotal,
              },
            },
            route: "GET /api/cron/recon-agent",
          },
          tx
        )
      );
    }

    await finishAgentRun({ orgId, runId, status: "Succeeded", now: new Date() });
    return {
      orgId,
      matched,
      expired,
      created,
      sourceUnavailable,
      sourceUnavailableClosed,
      sourceUnavailableDeferred,
      noiseExpired,
      refetchExpired,
      aiSuggested,
      aiFailures,
      openTotal,
    };
  } catch (e) {
    await finishAgentRun({
      orgId,
      runId,
      status: "Failed",
      now: new Date(),
      errorCode: boundedAgentRunErrorCode(e),
    });
    throw e;
  }
}

/**
 * RESOLVE every open recon card whose evidence no longer has a LIVE result, or
 * whose live result's fingerprint DIFFERS from the card's stored one.
 *
 * R11: the `AgentAction` status flip + projection retire became ONE call into
 * `resolveStaleInboxItems`. The staleness RULE is unchanged — a card is stale
 * when the re-derive over live domain state no longer reproduces it — and the
 * scope is still the evidence ids this sweep actually re-derived, which is what
 * keeps a partial sweep from closing a card it never looked at (D3: absence of
 * evidence may not close anything).
 */
export async function expireStaleCards(orgId: string, results: MatchResult[], now: Date): Promise<number> {
  // The live fingerprint per card-class identity, keyed exactly as the spine
  // keys it — `dedupeKey`, not a second local convention (C-17).
  const liveFingerprints = new Map<string, string>();
  for (const r of results) liveFingerprints.set(inboxDedupeKey.recon(r.evidenceId), r.fingerprint);

  const evidenceIds = Array.from(new Set(results.map((r) => r.evidenceId)));
  if (evidenceIds.length === 0) return 0;

  const closed = await withOrg(orgId, (tx) =>
    resolveStaleInboxItems(tx, orgId, now, {
      sourceAgent: RECON_SOURCE_AGENT,
      scopeSourceIds: evidenceIds,
      liveFingerprints,
      // Distinct from the noise self-cleanup's reason so the audit can tell a
      // match-drift apart from a reclassification.
      outcomeCode: "stale",
    })
  );
  return closed.length;
}

/**
 * PROPOSE one open card per live result. R11 replaces the `agentAction.create` +
 * `projectAttentionUpserts` pair with ONE `upsertInboxItem`, which carries the
 * savepoint + P2002-as-"already carded" behaviour this function taught it.
 *
 * WHAT CHANGED SEMANTICALLY, stated rather than buried: the legacy code created
 * a SECOND card when a finding's fingerprint moved (the expiry above having
 * retired the first). The spine updates the SAME row in place and bumps
 * `version` — contract §3 — because `dedupeKey` is the card-class identity and
 * an evidence row has exactly one open card, whatever its numbers currently
 * say. `created` therefore counts genuinely NEW cards; a re-fingerprinted card
 * is an update, not a create, and the run result says so honestly.
 */
export async function proposeCards(orgId: string, results: MatchResult[], now: Date): Promise<number> {
  if (results.length === 0) return 0;
  return withOrg(orgId, async (tx) => {
    let created = 0;
    for (const r of results) {
      if (r.invoiceSettled) continue;
      const actionType = actionTypeFor(r);
      const payload = buildCardPayload(r, actionType);
      const outcome = await upsertInboxItem(tx, orgId, now, {
        sourceAgent: RECON_SOURCE_AGENT,
        dedupeKey: inboxDedupeKey.recon(r.evidenceId),
        sourceType: RECON_EVIDENCE_SOURCE_TYPE,
        sourceId: r.evidenceId,
        kind: actionType as InboxItemKind,
        reason: r.reason,
        entityType: RECON_ENTITY_TYPE,
        entityId: r.evidenceId,
        evidenceId: r.evidenceId,
        financialsId: r.matchedFinancialsId,
        proposedActionKey: null,
        proposedArgs: payload as Prisma.InputJsonValue,
        // CONTENT hash over the whole card payload, so an additive display
        // change (the payer suggestion, which is deliberately OUT of the match
        // fingerprint) refreshes the card WITHOUT bumping `version` and 409ing
        // an open decision.
        proposalHash: inboxProposalHash(payload),
        sourceFingerprint: r.fingerprint,
        priorityTier: reconPriorityTierOverride(r),
      });
      if (outcome.outcome === "created") created += 1;
    }
    return created;
  });
}

/** The card's display payload — everything a human needs to decide without leaving the card
 *  (evidence + matched load context + both amounts + the outcome reasoning). OWNER REQ 2b:
 *  written AT CARD-CREATION TIME (never fetched at render) so the card is a point-in-time
 *  snapshot showing the order-id comparison (claimedRef vs matchedLoadNumber) + a per-signal
 *  breakdown. fingerprint is UNCHANGED by these additive display fields — staleness still turns
 *  on the match facts (match.ts buildFingerprint), so expire-on-drift is unaffected. */
function buildCardPayload(r: MatchResult, actionType: string): Record<string, unknown> {
  return {
    outcome: r.outcome,
    actionType,
    evidenceId: r.evidenceId,
    matchedFinancialsId: r.matchedFinancialsId,
    matchedLoadNumber: r.matchedLoadNumber,
    // The order-id comparison the card must SHOW: the payer's CLAIMED ref beside the
    // matched load's number (null → "no load carries this order id").
    claimedRef: r.claimedRef,
    payerLabel: r.payerLabel,
    evidenceAmountCents: r.evidenceAmountCents,
    grossRateCents: r.grossRateCents,
    // The per-signal breakdown (ref matched? payer matched? amount exact/short/over?).
    signals: r.signals,
    reason: r.reason,
    fingerprint: r.fingerprint,
    // PROPOSE-ONLY payer suggestion (recall fix F3) — only on a card whose payer went unresolved
    // with exactly ONE plausible customer. The one-click accept is validated SERVER-SIDE against
    // THIS stored value (decide.ts). Deliberately NOT in the fingerprint: a suggestion appearing
    // is not a change to the match facts and must not expire the card.
    payerSuggestion: r.payerSuggestion ?? null,
  };
}

// R11 DELETED the local `cardKey(evidenceId, actionType)` helper. The card-class
// identity is `inboxDedupeKey.recon(evidenceId)` now, minted in ONE place
// (`src/lib/inbox/contract.ts`) — a second local convention beside it is exactly
// the C-17 drift the contract centralises the formulas to prevent.

/** A withOrg-carrying tx type re-export (parity with verify-agent). */
export type ReconTx = Prisma.TransactionClient;
