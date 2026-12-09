/**
 * THE AR DUNNING PRODUCER — the two spine writes `run.ts` makes, split out at
 * the 600-LOC ceiling (`docs/ENGINEERING_STANDARDS.md` "Limits").
 *
 * The seam is a real one, not a line-count convenience: everything in `run.ts`
 * up to this point is DERIVATION — broker risk, the ladder, cooldowns and caps,
 * follow-up pauses, template rendering — and produces a list of proposals with
 * no side effects. This module is where that derivation meets the queue, and it
 * is the ONLY place in the AR agent that writes `InboxItem`.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * ONE IDENTITY, TWO USES — and that is the whole design
 * ────────────────────────────────────────────────────────────────────────────
 * `arDunningFingerprint` defines what makes a draft the SAME draft. The close
 * and the write both consume it:
 *
 *   · `closeStaleDunningCards` resolves every open card whose fingerprint no
 *     live proposal reproduces;
 *   · `writeDunningCards` stamps that same fingerprint on what it mints.
 *
 * Two implementations of that identity would be DEFECT_LOG C-17 with an
 * outbound email on the end: a draft judged fresh by one and stale by the other
 * either duns money already collected, or churns a card on every run.
 *
 * SERVER-ONLY: `withOrg`.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import { withOrg } from "@/lib/with-org";
import { toDayStringUTC } from "@/lib/date-utils";
import { upsertInboxItem, resolveStaleInboxItems } from "@/lib/inbox/producers";
import { inboxDedupeKey } from "@/lib/inbox/contract";
import { inboxProposalHash } from "@/lib/inbox/fingerprint";
import {
  AR_SOURCE_AGENT,
  AR_DUNNING_SOURCE_TYPE,
  ACTION_SEND_DUNNING,
  ACTION_FLAG_CALL,
  type DunningPayload,
} from "@/lib/ar-agent/dunning-payload";

/** One derived broker statement, exactly as `run.ts` builds it. */
export interface ArDunningProposal {
  readonly customerId: string;
  readonly reasoning: string;
  readonly payload: DunningPayload;
}

/**
 * Prisma returns date-day columns as `Date` objects, while `InboxItem.proposedArgs`
 * and the canonical proposal hasher accept JSON values only. Normalize the two
 * date-bearing fields at THIS producer boundary; never teach the generic hasher
 * how to coerce a `Date`, because silently accepting arbitrary class instances
 * would defeat its reject-rather-than-drop contract.
 *
 * Dunning works in whole UTC calendar days (`date-utils.ts`), so a Prisma Date,
 * an ISO instant, and a YYYY-MM-DD string naming the same UTC day intentionally
 * become the same stored value. Invalid dates throw before a card is written.
 */
function dunningDayForStorage(value: Date | string | null): string | null {
  if (value === null) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`dunning proposal carries an invalid date: ${JSON.stringify(value)}`);
  }
  return toDayStringUTC(parsed);
}

export function dunningPayloadForStorage(payload: DunningPayload): DunningPayload {
  const brokenPromise = payload.context.brokenPromise;
  return {
    ...payload,
    context: {
      ...payload.context,
      items: payload.context.items.map((item) => ({
        ...item,
        dueDate: dunningDayForStorage(item.dueDate),
      })),
      ...(brokenPromise === undefined
        ? {}
        : {
            brokenPromise: {
              ...brokenPromise,
              promisedDate: dunningDayForStorage(brokenPromise.promisedDate),
            },
          }),
    },
  };
}

/** Content hash for the exact JSON-safe draft persisted on the inbox row. */
export function arDunningProposalHash(payload: DunningPayload): string {
  return inboxProposalHash(dunningPayloadForStorage(payload) as unknown);
}

/**
 * THE DECISION-RELEVANT IDENTITY OF A DUNNING DRAFT — the covered invoice SET
 * with each invoice's amount and its own ladder rung, plus the statement level
 * and the broker.
 *
 * WHAT IS DELIBERATELY *NOT* IN IT: the rendered subject/body and any human
 * prose edit. Those move the `proposalHash` (refresh in place, no `version`
 * bump), never the fingerprint — re-rendering a template must not invalidate a
 * decision the owner has open (contract §1.3).
 */
export function arDunningFingerprint(payload: DunningPayload): string {
  return inboxProposalHash({
    level: payload.level,
    customerId: payload.customerId,
    items: payload.context.items.map((it) => ({
      financialsId: it.financialsId,
      grossRateCents: it.grossRateCents,
      perInvoiceLevel: it.perInvoiceLevel,
    })),
  });
}

/**
 * STALE-CONTENT CLOSE (D-2026-0709-3).
 *
 * A draft's payload is FROZEN at propose time. If a covered invoice is later
 * paid, voided or moved off billed terms, the card is now offering to chase
 * money that has already arrived — and approving it would dispatch a real email
 * (or, at level 4, a human) about a settled invoice.
 *
 * The legacy implementation decomposed this into two hand-written set
 * comparisons — SHRANK (a covered id is no longer chaseable) and GREW (the
 * broker gained a proposable invoice the frozen card omits) — plus a third
 * refinement for an invoice that fell back inside the broker's norm. All three
 * collapse to ONE question: does any live proposal still reproduce this card's
 * fingerprint? `arDunningFingerprint` covers the invoice set AND the amounts AND
 * the per-invoice rungs, so the answer is an equality rather than three rules
 * that could drift apart.
 *
 * SCOPE: the invoices this run derived, PLUS every currently-open draft's own
 * source slot. The second half is not optional — a broker who dropped out of the
 * proposal set entirely contributes no live key, and without its slot in the
 * scope its card could never close (see `resolveStaleInboxItems`, which refuses
 * to close anything outside its scope precisely so a partial sweep cannot
 * mass-close).
 *
 * Per-invoice `DunningEvent` history is UNTOUCHED: closing writes no events, no
 * ladder changes, no cap or cooldown effects.
 */
export async function closeStaleDunningCards(
  orgId: string,
  proposals: readonly ArDunningProposal[],
  now: Date
): Promise<number> {
  const liveFingerprints = new Map<string, string>();
  const scope: string[] = [];
  for (const { payload } of proposals) {
    scope.push(payload.financialsId);
    liveFingerprints.set(
      inboxDedupeKey.arDunning(payload.financialsId),
      arDunningFingerprint(payload)
    );
  }

  const openDrafts = await withOrg(orgId, (tx) =>
    tx.inboxItem.findMany({
      where: {
        orgId,
        sourceAgent: AR_SOURCE_AGENT,
        sourceType: AR_DUNNING_SOURCE_TYPE,
        state: { not: "Resolved" }, // prisma-not-ok: InboxItem.state is NOT NULL
      },
      select: { sourceId: true },
    })
  );
  for (const draft of openDrafts) scope.push(draft.sourceId);

  const closed = await withOrg(orgId, (tx) =>
    resolveStaleInboxItems(tx, orgId, now, {
      sourceAgent: AR_SOURCE_AGENT,
      scopeSourceIds: scope,
      liveFingerprints,
      outcomeCode: "stale_content",
    })
  );
  return closed.length;
}

/**
 * WRITE the cards, ONE PER BROKER STATEMENT. Returns the ids that now exist.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHAT REPLACED THE LEGACY `existingProposalBlocks` PER-BROKER-PER-DAY DEDUPE
 * ────────────────────────────────────────────────────────────────────────────
 * Two guards, and between them they cover everything it did:
 *
 *  · IDEMPOTENCY IS NOW STRUCTURAL. `InboxItem_open_dedupe_unique` on
 *    `(orgId, sourceAgent, dedupeKey)` means a broker's draft can exist at most
 *    once while open; a re-run refreshes that row instead of writing a second,
 *    and a genuinely concurrent run gets a P2002 the producer reads as "already
 *    carded". The legacy table had NO such index, which is the only reason a
 *    hand-written count-then-insert was needed at all.
 *  · NOT-TOO-SOON IS, AND ALWAYS WAS, THE LADDER'S JOB. The 4-day
 *    `SEND_COOLDOWN_DAYS` gate in `propose.ts` reads `DunningEvent` — a DOMAIN
 *    table the flip does not touch — so an invoice emailed today produces no
 *    proposal at all for four days. A DISMISSED card is `Suppressed`, which
 *    HOLDS its dedupe slot (contract §1.2), so it cannot be re-created either.
 *
 * THE GRAIN IS UNCHANGED AND THE KEY IS HONEST ABOUT IT: the CARD covers a whole
 * broker statement (`entityType: "Customer"`), and the key is the REPRESENTATIVE
 * invoice `payload.financialsId`, which is `context.items[0].financialsId` by
 * construction. That is also what the card is PRICED by — contract §4: a draft
 * is priced by ITS invoice, never the customer's whole AR balance, or one
 * customer dominates the top of the list and the queue stops being a work order.
 */
export async function writeDunningCards(
  orgId: string,
  proposals: readonly ArDunningProposal[],
  now: Date
): Promise<string[]> {
  return withOrg(orgId, async (tx) => {
    const ids: string[] = [];
    for (const { customerId, reasoning, payload } of proposals) {
      const actionType = payload.level === 4 ? ACTION_FLAG_CALL : ACTION_SEND_DUNNING;
      const storedPayload = dunningPayloadForStorage(payload);
      const outcome = await upsertInboxItem(tx, orgId, now, {
        sourceAgent: AR_SOURCE_AGENT,
        dedupeKey: inboxDedupeKey.arDunning(payload.financialsId),
        sourceType: AR_DUNNING_SOURCE_TYPE,
        sourceId: payload.financialsId,
        kind: "ar_dunning_draft",
        reason: reasoning,
        entityType: "Customer",
        entityId: customerId,
        customerId,
        financialsId: payload.financialsId,
        // A level-4 rung is an INTERNAL call note, not an email. It carries NO
        // proposed action key, so the card cannot offer `ar.send_dunning` — the
        // handler would refuse it anyway (`ar-dunning-prepare.ts`: "this draft
        // is a level-4 internal call note, not an email"), and a button that
        // exists only to be refused is the fake-actionable shape R7's totality
        // guard exists to kill.
        proposedActionKey: actionType === ACTION_FLAG_CALL ? null : "ar.send_dunning",
        proposedArgs: storedPayload as unknown as Prisma.InputJsonValue,
        proposalHash: arDunningProposalHash(storedPayload),
        sourceFingerprint: arDunningFingerprint(storedPayload),
      });
      if (outcome.itemId !== null) ids.push(outcome.itemId);
    }
    return ids;
  });
}
