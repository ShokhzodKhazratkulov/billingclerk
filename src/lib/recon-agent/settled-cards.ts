/** Positive invoice settlement closes payment work, never consumes its source.
 * Re-observe under locks; an in-flight command keeps ownership of its card. */
import "server-only";
import { withOrg } from "@/lib/with-org";
import { systemActor } from "@/lib/audit";
import { logActionCritical } from "@/lib/audit-critical";
import { settleInboxItem } from "@/lib/inbox/command-store";
import { computeMatchesInTx } from "./match-boundary";
import type { MatchResult } from "./match";
import { RECON_SOURCE_AGENT, RECON_EVIDENCE_SOURCE_TYPE } from "./constants";

const CLOSEABLE_STATES = ["Open", "Escalated", "Blocked", "Suppressed"] as const;
export const INVOICE_PAID_ELSEWHERE = "invoice_paid_elsewhere";

export async function settlePaidReconCards(
  orgId: string, results: readonly MatchResult[], now: Date,
): Promise<number> {
  let closed = 0;
  for (const result of results) {
    if (!result.invoiceSettled || result.matchedFinancialsId === null) continue;
    closed += await withOrg(orgId, async (tx) => {
      // Same order as the decision executor: InboxItem, then Financials.
      // SKIP LOCKED also leaves a currently claimed card to its command.
      const cards = await tx.$queryRaw<Array<{ id: string; state: string }>>`
        SELECT id, state FROM "InboxItem"
        WHERE "orgId" = ${orgId} AND "sourceAgent" = ${RECON_SOURCE_AGENT}
          AND "sourceType" = ${RECON_EVIDENCE_SOURCE_TYPE}
          AND "sourceId" = ${result.evidenceId} AND state <> 'Resolved'
        ORDER BY id FOR UPDATE SKIP LOCKED
      `;
      const closeable = cards.filter((card) =>
        CLOSEABLE_STATES.some((state) => state === card.state));
      if (closeable.length === 0) return 0;
      // A concurrent receipt reversal must commit before our fresh read or
      // wait until this observation commits. Never close from the sweep snapshot.
      await tx.$queryRaw`
        SELECT id FROM "Financials"
        WHERE "orgId" = ${orgId} AND id = ${result.matchedFinancialsId} FOR SHARE
      `;
      const [live] = await computeMatchesInTx(tx, orgId, [result.evidenceId]);
      if (!live?.invoiceSettled || live.matchedFinancialsId !== result.matchedFinancialsId) return 0;

      let count = 0;
      for (const card of closeable) {
        const won = await settleInboxItem(tx, {
          orgId, itemId: card.id, state: "Resolved", executionState: "Verified",
          outcomeCode: INVOICE_PAID_ELSEWHERE, outcomeRef: live.matchedFinancialsId,
          observedAt: now, outcomeVerifiedAt: now, resolvedAt: now, blockedReason: null,
          observedState: { financialsId: live.matchedFinancialsId, invoiceStatus: "Paid",
            openBalanceCents: 0, evidenceId: live.evidenceId, evidenceConsumed: false },
          fromStates: CLOSEABLE_STATES,
        });
        if (won !== 1) continue;
        await logActionCritical(systemActor(orgId, "recon-settlement"), {
          action: "inbox.payment_evidence.invoice_paid", entityType: "InboxItem", entityId: card.id,
          changes: { after: { outcomeCode: INVOICE_PAID_ELSEWHERE,
            financialsId: live.matchedFinancialsId, evidenceId: live.evidenceId } },
        }, tx);
        count += 1;
      }
      return count;
    });
  }
  return closed;
}
