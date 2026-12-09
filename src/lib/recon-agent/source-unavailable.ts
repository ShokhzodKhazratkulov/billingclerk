/**
 * The terminal archive boundary for source-less payment evidence.
 *
 * This is separate from matching because provenance decides whether a row may
 * participate at all; it is not another match signal. The guarded evidence
 * transition, card settlement, and their critical audits share one tenant-scoped
 * transaction. A live `Processing` card is deliberately left to command
 * reconciliation, while the write-time booking guard independently refuses the
 * same evidence.
 */
import "server-only";

import { systemActor } from "@/lib/audit";
import { logActionCritical } from "@/lib/audit-critical";
import { settleInboxItem } from "@/lib/inbox/command-store";
import { withOrg } from "@/lib/with-org";
import {
  ACTIVE_EVIDENCE_STATUSES,
  EVIDENCE_STATUS,
  RECON_EVIDENCE_SOURCE_TYPE,
  RECON_SOURCE_AGENT,
} from "./constants";

/** A source-less row is retained for audit but is not payment evidence
 * the product can ask a person to act on. This is deliberately distinct from
 * `not_billing`: the system is saying "unverifiable", not deciding what the
 * pasted content represented. */
export const SOURCE_UNAVAILABLE_OUTCOME = "source_unavailable";

const SOURCE_UNAVAILABLE_SETTLE_STATES = [
  "Open",
  "Escalated",
  "Blocked",
  "Suppressed",
] as const;

export interface SourceUnavailableArchiveResult {
  /** Evidence rows that moved from an active status in this transaction. */
  readonly archived: number;
  /** Every requested evidence id already proven to be in the terminal archive. */
  readonly evidenceIds: readonly string[];
  /** Cards this transaction safely resolved. */
  readonly cardsClosed: number;
  /** Cards held by a live command (or that won a concurrent claim) and left alone. */
  readonly cardsDeferred: number;
}

/** Find every still-active source-less row that must cross the archive boundary,
 * including `matched` rows the ordinary unmatched/held worklist omits. */
export async function findActiveSourceUnavailableEvidenceIds(
  orgId: string
): Promise<string[]> {
  return withOrg(orgId, async (tx) => {
    const rows = await tx.paymentEvidence.findMany({
      where: {
        orgId,
        sourceDocumentId: null,
        sourceBrokerReplyId: null,
        status: { in: [...ACTIVE_EVIDENCE_STATUSES] },
      },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  });
}

/**
 * Atomically retire the provenance class the product can prove is unusable:
 * rows with neither stored source pointer. A transport label such as `email`
 * is not proof that the source was durably archived. The guarded
 * UPDATE is the selection, so a concurrent booking that consumes the evidence
 * wins instead of being overwritten. Card settlement refuses `Processing`, so
 * cleanup never stomps a live command.
 */
export async function archiveSourceUnavailableEvidence(
  orgId: string,
  evidenceIds: readonly string[],
  now: Date = new Date()
): Promise<SourceUnavailableArchiveResult> {
  const ids = [...new Set(evidenceIds.filter((id) => id.length > 0))];
  if (ids.length === 0) {
    return { archived: 0, evidenceIds: [], cardsClosed: 0, cardsDeferred: 0 };
  }

  return withOrg(orgId, async (tx) => {
    // ONE CAS statement: terminal/human-decided rows match zero and are never
    // overwritten. `updateManyAndReturn` gives us the exact rows this statement
    // won so every mutation receives a fail-closed audit in this transaction.
    const changed = await tx.paymentEvidence.updateManyAndReturn({
      where: {
        orgId,
        id: { in: ids },
        sourceDocumentId: null,
        sourceBrokerReplyId: null,
        status: { in: [...ACTIVE_EVIDENCE_STATUSES] },
      },
      data: {
        status: EVIDENCE_STATUS.sourceUnavailable,
        matchedFinancialsId: null,
      },
      select: { id: true },
    });

    for (const row of changed) {
      await logActionCritical(
        systemActor(orgId, "payment-evidence-source-guard"),
        {
          action: "payment_evidence.archived_source_unavailable",
          entityType: "PaymentEvidence",
          entityId: row.id,
          changes: {
            after: {
              status: EVIDENCE_STATUS.sourceUnavailable,
              matchedFinancialsId: null,
              reason: "payment evidence has no verifiable source",
            },
          },
        },
        tx
      );
    }

    // Include rows archived by an earlier attempt whose card audit/settlement
    // was deferred. This read cannot expand beyond the caller's bounded ids.
    const archivedRows = await tx.paymentEvidence.findMany({
      where: {
        orgId,
        id: { in: ids },
        sourceDocumentId: null,
        sourceBrokerReplyId: null,
        status: EVIDENCE_STATUS.sourceUnavailable,
      },
      select: { id: true },
    });
    const archivedIds = archivedRows.map((row) => row.id);
    if (archivedIds.length === 0) {
      return { archived: changed.length, evidenceIds: [], cardsClosed: 0, cardsDeferred: 0 };
    }

    const cards = await tx.inboxItem.findMany({
      where: {
        orgId,
        sourceAgent: RECON_SOURCE_AGENT,
        sourceType: RECON_EVIDENCE_SOURCE_TYPE,
        sourceId: { in: archivedIds },
        state: { not: "Resolved" }, // prisma-not-ok: InboxItem.state is NOT NULL
      },
      select: { id: true, kind: true, sourceId: true },
    });

    let cardsClosed = 0;
    for (const card of cards) {
      const settled = await settleInboxItem(tx, {
        orgId,
        itemId: card.id,
        state: "Resolved",
        executionState: "Verified",
        outcomeCode: SOURCE_UNAVAILABLE_OUTCOME,
        outcomeRef: card.sourceId,
        observedAt: now,
        observedState: {
          evidenceId: card.sourceId,
          status: EVIDENCE_STATUS.sourceUnavailable,
          sourceAvailable: false,
        },
        outcomeVerifiedAt: now,
        resolvedAt: now,
        blockedReason: null,
        fromStates: SOURCE_UNAVAILABLE_SETTLE_STATES,
      });
      if (settled !== 1) continue;
      cardsClosed += 1;
      await logActionCritical(
        systemActor(orgId, "payment-evidence-source-guard"),
        {
          action: "inbox.payment_evidence.source_unavailable",
          entityType: "InboxItem",
          entityId: card.id,
          changes: {
            after: {
              kind: card.kind,
              evidenceId: card.sourceId,
              outcomeCode: SOURCE_UNAVAILABLE_OUTCOME,
            },
          },
        },
        tx
      );
    }

    return {
      archived: changed.length,
      evidenceIds: archivedIds,
      cardsClosed,
      cardsDeferred: cards.length - cardsClosed,
    };
  });
}
