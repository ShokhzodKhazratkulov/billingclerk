/**
 * THE PRODUCER WRITE PATH — the ONE way an agent mints an `InboxItem` (R11).
 *
 * Before this module there were five `agentAction.create` sites, each followed
 * by its own `projectAttentionUpserts` dual-write into `NeedsAttentionItem`.
 * That fan-out is what R11 deletes: a producer now performs ONE write, against
 * ONE table, through ONE function, and the projection layer is gone.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHAT THIS MODULE OWNS, AND WHY EACH PIECE IS HERE AND NOT AT THE CALL SITE
 * ────────────────────────────────────────────────────────────────────────────
 *  · **dedupeKey** comes from `inboxDedupeKey` (`./contract.ts`) — the ONE place
 *    the formulas live. A producer passes the key it built there; this module
 *    refuses a card that carries none, because a null `dedupeKey` opts the row
 *    OUT of `InboxItem_open_dedupe_unique` (the index is partial on
 *    `dedupeKey IS NOT NULL`) and silently restores the duplicate-card failure
 *    the whole partial unique exists to prevent.
 *  · **priorityRank** is minted through `inboxPriorityRank` from the kind→tier
 *    law below — never a hand-computed integer. The read path sorts by the
 *    INTEGER (`read.ts`), so an off-band rank is a card in the wrong tier that
 *    nothing else notices.
 *  · **exposure is derived AT CREATION** through `deriveExposure`
 *    (`./exposure.ts`, owner ruling D6) and written with its band in the SAME
 *    statement. A producer that left `exposureCents` null "for the repricer"
 *    would put a real dollar figure in the unpriced band until the next
 *    reprice — i.e. the top of the owner's money-ranked list would be wrong for
 *    a whole cron interval.
 *  · **`version` / `sourceFingerprint` discipline** (contract §1.3): `version`
 *    increments ONLY when `sourceFingerprint` changes. A re-run that merely
 *    re-prices or re-ranks an item must NOT bump it, or every open decision on
 *    the owner's screen 409s against a CAS it cannot win.
 *  · **P2002 = "already carded"**, savepoint-wrapped — the `proposeCards`
 *    pattern from `recon-agent/run.ts:554-618`, ported verbatim (and already
 *    ported once, into `pipeline-alarms.ts:fireAlarm`). Without the savepoint a
 *    unique violation aborts the surrounding Postgres transaction (25P02) and
 *    the whole sweep dies on a routine concurrent write.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * THE ONE STATE WRITE THIS MODULE IS ALLOWED TO MAKE, AND ITS JUSTIFICATION
 * ────────────────────────────────────────────────────────────────────────────
 * Contract §6 says "the executor is the only writer of `state`". `resolveStale`
 * below writes `Resolved` from a producer, and it does so under exactly the
 * exception `pipeline-alarms.ts` already documents and D3 already frames:
 *
 *   · it resolves ONLY on a POSITIVE OBSERVATION of domain state — the producer
 *     has just re-derived every live finding from `Financials` / `Load` /
 *     `PaymentEvidence` in this same pass, and the card being closed is one
 *     whose finding demonstrably NO LONGER EXISTS or whose numbers moved.
 *     Absence of evidence never closes anything: a sweep that read nothing
 *     (`live.size === 0` with no scope) resolves nothing, and the scope
 *     argument is mandatory precisely so a partial sweep cannot mass-close.
 *   · every close writes a fail-closed critical audit row, and the item is
 *     re-derivable — the very next pass re-mints the card if the finding holds.
 *
 * This is the same job the legacy `expireStaleCards` did in every producer; the
 * difference is that it is now ONE implementation instead of three, and it
 * cannot be reached without a scope.
 *
 * SERVER-ONLY (C-8): reaches `Prisma.TransactionClient` and `deriveExposure`.
 * The vocabulary a client needs lives in `./contract.ts` / `./list-types.ts`.
 */
import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { logActionCritical } from "@/lib/audit-critical";
import { systemActor } from "@/lib/audit";
// IDENTITY ONLY — `graph-ids.ts` imports no LangGraph and no engine, exactly so
// a producer can name a graph without loading one (DEFECT_LOG C-21).
import { DECIDE_GRAPH, decideThreadId } from "@/lib/graph/graphs/graph-ids";
import {
  INBOX_ITEM_KINDS,
  type InboxItemKind,
  type InboxPriorityTier,
} from "./contract";
import { inboxPriorityRank } from "./priority-rank";
import { deriveExposure, exposureBandFor } from "./exposure";

/**
 * THE KIND→TIER LAW. One table, so "which cards outrank which" is a reviewable
 * decision instead of a literal scattered across five producers.
 *
 * `Pipeline` is reserved for intake alarms (a drought means every dollar figure
 * below it is a lie — contract §8) and is minted by `pipeline-alarms.ts`, not
 * here. `Now` is reserved for the ONE card class where a human click books
 * money that has already arrived; everything else is `Today` (a decision with a
 * clock on it) or `Review` (a finding with no clock).
 *
 * Totality over `INBOX_ITEM_KINDS` is asserted in `producers.test.ts`: a kind
 * added to the contract with no tier here would fall through to a default and
 * rank silently, which is the "hand-copied list drifts quietly" trap
 * `priority-rank.ts`'s header warns about.
 */
export const INBOX_KIND_TIER: Record<InboxItemKind, InboxPriorityTier> = {
  // recon — money that has ARRIVED and is waiting on a decision.
  recon_mark_paid: "Now",
  recon_short_pay: "Today",
  recon_over_pay: "Today",
  recon_already_paid: "Review",
  recon_ambiguous: "Today",
  recon_unmatched: "Today",
  recon_needs_review: "Review",
  // verify — money already on the books that may be WRONG. No cash is waiting.
  verify_gross_mismatch: "Today",
  verify_no_doc: "Review",
  verify_post_doc_drift: "Today",
  verify_vin_mismatch: "Review",
  verify_route_mismatch: "Review",
  verify_parse_unconfirmed: "Review",
  // ar — outbound chase + the human replies it produces.
  ar_dunning_draft: "Today",
  ar_reply_triage: "Today",
  // watch — minted by pipeline-alarms.ts, listed so the table stays total.
  pipeline_alarm: "Pipeline",
};

/** The prose the card renders as its explanation (`inbox-card.tsx` draws
 *  `reasonCode`, and `read.ts`'s search matches it). Bounded so one producer's
 *  runaway string cannot bloat every row of the list query's payload. */
export const INBOX_REASON_MAX_CHARS = 500;

/** What one producer pass is asking the spine to hold. Every field a caller
 *  MUST decide is required; everything the spine can derive is derived. */
export interface InboxCardInput {
  /** `recon` | `verify` | `ar` — the dedupeKey namespace column. */
  readonly sourceAgent: string;
  /** From `inboxDedupeKey.*` ONLY. Never hand-built (see the header). */
  readonly dedupeKey: string;
  /** The loose (kind, id) origin pair. `sourceId` is often a DOMAIN id, which
   *  is why `InboxItem_open_source_unique` is PARTIAL (C-1). */
  readonly sourceType: string;
  readonly sourceId: string;
  /** C-19 attribution: which credential produced the row. Defaults to `agent`. */
  readonly sourceChannel?: string;
  readonly kind: InboxItemKind;
  /** The operator-facing sentence. Truncated, never dropped. */
  readonly reason: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly customerId?: string | null;
  readonly loadId?: string | null;
  readonly financialsId?: string | null;
  readonly evidenceId?: string | null;
  readonly proposedActionKey?: string | null;
  readonly proposedArgs?: Prisma.InputJsonValue | null;
  /** CONTENT hash. Distinct from `dedupeKey`'s semantic identity: it decides
   *  whether an existing open card is UPDATED IN PLACE (contract §3). */
  readonly proposalHash?: string | null;
  readonly proposedBy?: "rule" | "llm";
  /** The producer's own decision-relevant source-state hash. A CHANGE here —
   *  and ONLY a change here — bumps `version` (contract §1.3). */
  readonly sourceFingerprint: string;
  /** Optional policy override within the declared tier vocabulary. */
  readonly priorityTier?: InboxPriorityTier;
  /** Slots down inside the kind's tier band. Clamped by `inboxPriorityRank`. */
  readonly priorityOffset?: number;
}

export type InboxUpsertOutcome =
  /** A new card exists that did not before. */
  | "created"
  /** An open card was updated in place; `version` bumped (fingerprint changed). */
  | "updated"
  /** An open card was refreshed (exposure/rank/prose); `version` UNTOUCHED. */
  | "refreshed"
  /** An identical open card already existed. Nothing was written. */
  | "unchanged"
  /** A concurrent producer won the slot (P2002 on a partial unique). */
  | "already-carded";

export interface InboxUpsertResult {
  readonly itemId: string | null;
  readonly outcome: InboxUpsertOutcome;
}

const CREATE_SAVEPOINT = "inbox_producer_create";

/**
 * Mint or refresh ONE inbox card, inside the CALLER's transaction.
 *
 * Runs in the caller's `withOrg` transaction on purpose: a producer that
 * derived a finding and then opened its own transaction to card it could
 * commit the card after the fact it describes stopped being true.
 */
export async function upsertInboxItem(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date,
  card: InboxCardInput
): Promise<InboxUpsertResult> {
  if (card.dedupeKey.length === 0) {
    // A null/empty dedupeKey opts the row out of the partial unique entirely.
    // Refuse loudly rather than mint a card nothing can de-duplicate (C-5's
    // "throw on garbage" applied to an identity string).
    throw new Error(`upsertInboxItem: ${card.kind} produced an empty dedupeKey`);
  }

  const existing = await tx.inboxItem.findFirst({
    where: {
      orgId,
      sourceAgent: card.sourceAgent,
      dedupeKey: card.dedupeKey,
      // `state` is `String @default("Open")`, never NULL, so the negation cannot
      // silently drop rows (C-1). This is the SAME predicate the two partial
      // uniques carry: every non-terminal state HOLDS the slot.
      state: { not: "Resolved" }, // prisma-not-ok: InboxItem.state is NOT NULL
    },
    select: {
      id: true,
      version: true,
      sourceFingerprint: true,
      proposalHash: true,
      reasonCode: true,
    },
  });

  if (existing !== null) {
    return updateOpenItem(tx, orgId, now, card, existing);
  }
  return createItem(tx, orgId, now, card);
}

interface OpenItemRow {
  id: string;
  version: number;
  sourceFingerprint: string;
  proposalHash: string | null;
  reasonCode: string;
}

/**
 * UPDATE IN PLACE, never a second card (contract §3). Two distinct cases, and
 * the difference between them is the whole reason `proposalHash` is a separate
 * column from `dedupeKey`:
 *
 *  · `sourceFingerprint` changed  → the FACTS moved. Bump `version`, so any
 *    decision the owner had open against the old facts loses its CAS rather
 *    than committing against numbers that are gone.
 *  · only the content/prose/price moved → refresh the row, leave `version`
 *    alone. Contract §1.3: a background reprice that bumps `version` 409s every
 *    open decision on the owner's screen.
 */
async function updateOpenItem(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date,
  card: InboxCardInput,
  existing: OpenItemRow
): Promise<InboxUpsertResult> {
  const proposalHash = card.proposalHash ?? null;
  const reasonCode = boundedReason(card.reason);
  const priorityTier = card.priorityTier ?? INBOX_KIND_TIER[card.kind];
  const fingerprintChanged = existing.sourceFingerprint !== card.sourceFingerprint;
  const contentChanged =
    existing.proposalHash !== proposalHash || existing.reasonCode !== reasonCode;

  const exposure = await deriveExposure(tx, orgId, {
    id: existing.id,
    evidenceId: card.evidenceId ?? null,
    financialsId: card.financialsId ?? null,
    loadId: card.loadId ?? null,
  });

  if (!fingerprintChanged && !contentChanged) {
    // Nothing about the FACTS moved. Re-price and re-rank under current policy,
    // but never re-age the decision or touch its CAS token.
    await tx.inboxItem.updateMany({
      where: { orgId, id: existing.id },
      data: {
        exposureCents: exposure.cents,
        exposureBand: exposureBandFor(exposure.cents),
        exposureBasis: exposure.basis,
        exposureAt: now,
        priorityTier,
        priorityRank: inboxPriorityRank(priorityTier, card.priorityOffset ?? 0),
      },
    });
    return { itemId: existing.id, outcome: "unchanged" };
  }

  await tx.inboxItem.updateMany({
    where: { orgId, id: existing.id },
    data: {
      kind: card.kind,
      reasonCode,
      entityType: card.entityType,
      entityId: card.entityId,
      customerId: card.customerId ?? null,
      loadId: card.loadId ?? null,
      financialsId: card.financialsId ?? null,
      evidenceId: card.evidenceId ?? null,
      proposedActionKey: card.proposedActionKey ?? null,
      proposedArgs: (card.proposedArgs ?? undefined) as Prisma.InputJsonValue | undefined,
      proposalHash,
      // Any prior advisory judgment described the previous proposal/prose.
      // The nested CAS fields make it unreadable already; clear the summary
      // metadata too so no diagnostic surface calls stale output current.
      modelId: null,
      promptVersion: null,
      confidenceBand: null,
      priorityTier,
      priorityRank: inboxPriorityRank(priorityTier, card.priorityOffset ?? 0),
      priorityAt: now,
      exposureCents: exposure.cents,
      exposureBand: exposureBandFor(exposure.cents),
      exposureBasis: exposure.basis,
      exposureAt: now,
      // THE DISCIPLINE. Both columns move together or neither does.
      ...(fingerprintChanged
        ? { sourceFingerprint: card.sourceFingerprint, version: { increment: 1 } }
        : {}),
    },
  });
  return { itemId: existing.id, outcome: fingerprintChanged ? "updated" : "refreshed" };
}

/**
 * CREATE, savepoint-wrapped. A P2002 on EITHER partial unique
 * (`InboxItem_open_dedupe_unique`, `InboxItem_open_source_unique`) means a
 * concurrent producer already carded this fact — skip, never retry, never
 * count. Anything else propagates.
 *
 * `reopenedCount` carries forward from the most recent RESOLVED sibling on the
 * same `dedupeKey`, the way `fireAlarm` does: a finding that resolved and came
 * back is a REOPEN of one episode identity, not an unrelated new fact.
 */
async function createItem(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date,
  card: InboxCardInput
): Promise<InboxUpsertResult> {
  const id = randomUUID();
  const tier = card.priorityTier ?? INBOX_KIND_TIER[card.kind];

  const priorResolved = await tx.inboxItem.findFirst({
    where: { orgId, sourceAgent: card.sourceAgent, dedupeKey: card.dedupeKey, state: "Resolved" },
    orderBy: { resolvedAt: "desc" },
    select: { reopenedCount: true },
  });

  const exposure = await deriveExposure(tx, orgId, {
    id,
    evidenceId: card.evidenceId ?? null,
    financialsId: card.financialsId ?? null,
    loadId: card.loadId ?? null,
  });

  await tx.$executeRawUnsafe(`SAVEPOINT ${CREATE_SAVEPOINT}`);
  try {
    await tx.inboxItem.create({
      data: {
        id,
        orgId,
        // The canonical scheme minted by the ONE builder (R10). The id is
        // pre-generated above precisely so the thread id and the row agree.
        threadId: decideThreadId(orgId, id),
        graphKey: DECIDE_GRAPH.graphKey,
        graphVersion: DECIDE_GRAPH.graphVersion,
        sourceType: card.sourceType,
        sourceId: card.sourceId,
        sourceAgent: card.sourceAgent,
        sourceChannel: card.sourceChannel ?? "agent",
        kind: card.kind,
        reasonCode: boundedReason(card.reason),
        entityType: card.entityType,
        entityId: card.entityId,
        customerId: card.customerId ?? null,
        loadId: card.loadId ?? null,
        financialsId: card.financialsId ?? null,
        evidenceId: card.evidenceId ?? null,
        proposedActionKey: card.proposedActionKey ?? null,
        proposedArgs: (card.proposedArgs ?? undefined) as Prisma.InputJsonValue | undefined,
        proposalHash: card.proposalHash ?? null,
        proposedBy: card.proposedBy ?? "rule",
        priorityTier: tier,
        priorityRank: inboxPriorityRank(tier, card.priorityOffset ?? 0),
        priorityAt: now,
        firstSeenAt: now,
        exposureCents: exposure.cents,
        exposureBand: exposureBandFor(exposure.cents),
        exposureBasis: exposure.basis,
        exposureAt: now,
        sourceFingerprint: card.sourceFingerprint,
        dedupeKey: card.dedupeKey,
        reopenedCount: priorResolved === null ? 0 : priorResolved.reopenedCount + 1,
      },
      select: { id: true },
    });
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${CREATE_SAVEPOINT}`);
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${CREATE_SAVEPOINT}`);
    return { itemId: null, outcome: "already-carded" };
  }
  return { itemId: id, outcome: "created" };
}

// ---------------------------------------------------------------------------
// The stale close
// ---------------------------------------------------------------------------

/** One card the sweep decided is no longer live, with the reason it says so. */
export interface StaleInboxClose {
  readonly itemId: string;
  readonly reason: string;
}

/**
 * The producer-side close: RESOLVE every open card in `scope` whose dedupeKey is
 * not in `liveKeys`, or whose stored `sourceFingerprint` differs from the live
 * one. Returns the ids it actually won.
 *
 * `scope` IS MANDATORY AND IS NOT A CONVENIENCE. It bounds the close to the
 * `sourceId`s this pass actually re-derived, so a partial sweep — one that read
 * five evidence rows out of five hundred — can only close cards about those
 * five. Without it, "I found no live finding" would mean "close everything",
 * which is absence of evidence closing cards, exactly what D3 forbids.
 * An empty scope closes nothing.
 */
export async function resolveStaleInboxItems(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date,
  input: {
    readonly sourceAgent: string;
    /** The `sourceId` values this pass re-derived. Empty ⇒ no-op. */
    readonly scopeSourceIds: readonly string[];
    /** dedupeKey → the live `sourceFingerprint` for it. */
    readonly liveFingerprints: ReadonlyMap<string, string>;
    /** Stamped on every close; distinguishes a self-cleanup from a drift. */
    readonly outcomeCode: string;
  }
): Promise<string[]> {
  if (input.scopeSourceIds.length === 0) return [];

  const open = await tx.inboxItem.findMany({
    where: {
      orgId,
      sourceAgent: input.sourceAgent,
      sourceId: { in: [...input.scopeSourceIds] },
      state: { not: "Resolved" }, // prisma-not-ok: InboxItem.state is NOT NULL
    },
    select: { id: true, kind: true, dedupeKey: true, sourceFingerprint: true },
  });

  const closed: string[] = [];
  for (const item of open) {
    if (item.dedupeKey !== null) {
      const live = input.liveFingerprints.get(item.dedupeKey);
      if (live !== undefined && live === item.sourceFingerprint) continue; // still current
    }
    // Guarded: a concurrent decide that already claimed the item wins, and this
    // pass records nothing for it. Never a discarded count
    // (`execute-command.ts:266-296`, the one-click-two-effects lesson).
    const res = await tx.inboxItem.updateMany({
      where: { orgId, id: item.id, state: { not: "Resolved" } }, // prisma-not-ok: NOT NULL
      data: {
        state: "Resolved",
        executionState: "Verified",
        outcomeCode: input.outcomeCode,
        observedAt: now,
        outcomeVerifiedAt: now,
        resolvedAt: now,
      },
    });
    if (res.count !== 1) continue;
    closed.push(item.id);
    await logActionCritical(
      systemActor(orgId, `inbox-producer.${input.sourceAgent}`),
      {
        action: "inbox.producer.resolve_stale",
        entityType: "InboxItem",
        entityId: item.id,
        changes: {
          after: { kind: item.kind, outcomeCode: input.outcomeCode, dedupeKey: item.dedupeKey },
        },
      },
      tx
    );
  }
  return closed;
}

/**
 * RESOLVE ONE named item, guarded, with a fail-closed critical audit.
 *
 * The single-item form of `resolveStaleInboxItems`, for the producer-side
 * sweeps whose decision is made per card OUTSIDE the transaction (the recon
 * noise sweeps re-fetch and re-parse a stored `.eml` over the network, which
 * may not happen inside a `withOrg` transaction — 15 s ceiling, `with-org.ts`).
 *
 * @returns true only when THIS call won the flip. A count of 0 means the item
 *   moved out from under the sweep — a real decision claimed it — and it is
 *   left alone rather than clobbered. Never a discarded count.
 */
export async function resolveInboxItemById(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date,
  input: { readonly itemId: string; readonly sourceAgent: string; readonly outcomeCode: string }
): Promise<boolean> {
  const res = await tx.inboxItem.updateMany({
    where: { orgId, id: input.itemId, state: { not: "Resolved" } }, // prisma-not-ok: NOT NULL
    data: {
      state: "Resolved",
      executionState: "Verified",
      outcomeCode: input.outcomeCode,
      observedAt: now,
      outcomeVerifiedAt: now,
      resolvedAt: now,
    },
  });
  if (res.count !== 1) return false;
  await logActionCritical(
    systemActor(orgId, `inbox-producer.${input.sourceAgent}`),
    {
      action: "inbox.producer.resolve_stale",
      entityType: "InboxItem",
      entityId: input.itemId,
      changes: { after: { outcomeCode: input.outcomeCode } },
    },
    tx
  );
  return true;
}

// ---------------------------------------------------------------------------
// Pure helpers, exported so the flip rehearsal can call the SAME derivation
// ---------------------------------------------------------------------------

/** The prose the card renders, bounded. Truncation is marked so nobody mistakes
 *  a cut sentence for the producer's whole answer. */
export function boundedReason(reason: string): string {
  const trimmed = reason.trim();
  if (trimmed.length <= INBOX_REASON_MAX_CHARS) return trimmed;
  return `${trimmed.slice(0, INBOX_REASON_MAX_CHARS - 1)}…`;
}

/** Every kind the contract declares, with the tier this module would mint it
 *  in. Exported for the totality test and the flip rehearsal's report. */
export function inboxKindTiers(): ReadonlyArray<{ kind: InboxItemKind; tier: InboxPriorityTier }> {
  return INBOX_ITEM_KINDS.map((kind) => ({ kind, tier: INBOX_KIND_TIER[kind] }));
}
