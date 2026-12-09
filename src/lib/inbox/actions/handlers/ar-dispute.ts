/**
 * `ar.mark_disputed` — HOLD THE COLLECTIONS LADDER, on a human's click.
 *
 * The engine is `ar-agent/reply-approve.ts`'s `setArFollowUpPause`, called with
 * `outcome: "dispute"` — the SAME function the reply-triage approval path uses,
 * inside the caller's transaction, with the same date semantics, the same
 * one-active-row replacement and the same savepoint retry on the partial unique
 * (`ArFollowUp_org_customer_active_key`, one active follow-up per broker). No
 * behaviour is re-implemented here; this handler resolves the broker, calls it,
 * and reads the result back.
 *
 * WHY THIS MATTERS MORE THAN IT LOOKS. The card this action sits on is a dunning
 * DRAFT — the next email in a ladder. "Mark disputed" is the operator saying
 * *do not send this, the customer is contesting it*, and the only honest
 * implementation of that is one that stops the ladder in the database rather
 * than hiding the card. A dismissal would hide the draft and leave the agent
 * free to re-propose it tomorrow; the follow-up row is what actually makes
 * `run.ts` skip this broker (`propose.ts`: "holds the ladder — the broker
 * committed to pay (promise) or disputed (hold)").
 *
 * IT SENDS NOTHING AND MOVES NO MONEY. `mutates: ["ArFollowUp"]` is the whole
 * blast radius: no `DunningEvent`, no `Financials`, no provider call. The
 * ladder's window (`DISPUTE_HOLD_DAYS`) is owned by the engine and is not an
 * argument — a caller-chosen hold length would let one click silence a broker's
 * collections indefinitely.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import { logAction } from "@/lib/audit";
// R11: `ar-agent/reply-approve.ts` was deleted with the legacy decide path; the
// pause engine MOVED to `follow-up-pause.ts` — see that file's header for the one
// behaviour change (leftover drafts are SUPPRESSED until the hold lapses, not
// resolved, so the pause cannot be undone by the next producer run).
import { setArFollowUpPause } from "@/lib/ar-agent/follow-up-pause";
import type { markDisputedArgsSchema } from "../catalog";
import type {
  InboxLocalExecuteContext,
  InboxLocalHandler,
  InboxObservation,
  InboxPreconditionResult,
} from "../handler-contract";
import type { InboxItemRow } from "../../command-rows";
import { baseItemPrecondition, itemExposure } from "./common";

type MarkDisputedArgs = z.infer<typeof markDisputedArgsSchema>;

/** `ArFollowUp.kind` for a dispute hold — the engine's own literal. */
const DISPUTE_HOLD_KIND = "dispute-hold";
const FOLLOW_UP_ACTIVE = "active";

class MarkDisputedRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarkDisputedRefusal";
  }
}

/** Which broker this card is about, CONFIRMED to exist in this tenant (C-6). */
async function resolveCustomerId(
  tx: Prisma.TransactionClient,
  orgId: string,
  item: InboxItemRow
): Promise<string | null> {
  const candidate =
    item.customerId ?? (item.entityType === "Customer" ? item.entityId : null);
  if (candidate === null || candidate.length === 0) return null;
  const customer = await tx.customer.findFirst({
    where: { orgId, id: candidate },
    select: { id: true },
  });
  return customer?.id ?? null;
}

export const markDisputedHandler: InboxLocalHandler<MarkDisputedArgs> = {
  actionId: "ar.mark_disputed",
  effectClass: "local",
  // `disputeReason`, NOT `reason`: `reason` is a RESERVED receipt field written
  // last by the executor, so a summary key of that name would be silently
  // overwritten and a reader could not tell the operator's words from the
  // system's. `handlers/index.ts` refuses the collision at module load — which
  // is exactly how this name got chosen.
  summaryKeys: ["customerId", "followUpKind", "pausedUntil", "disputeReason", "expiredProposals"],
  exposure: itemExposure,

  async preconditions(tx, orgId, item): Promise<InboxPreconditionResult> {
    const base = await baseItemPrecondition(tx, orgId, item);
    if (base.outcome !== "fresh") return base;
    const customerId = await resolveCustomerId(tx, orgId, item);
    if (customerId === null) {
      return {
        outcome: "gone",
        reason: "this card names no broker in this organization, so no ladder can be held",
      };
    }
    // A live dispute hold already covers this broker. Refusing (rather than
    // replacing it and reporting success) keeps `observe()`'s claim meaningful:
    // the second click would write a NEW window over an existing one and read
    // back as a change that the operator did not actually cause.
    const active = await tx.arFollowUp.findFirst({
      where: { orgId, customerId, status: FOLLOW_UP_ACTIVE, kind: DISPUTE_HOLD_KIND },
      select: { id: true, pausedUntil: true },
    });
    if (active !== null) {
      return {
        outcome: "stale",
        reason: `this broker is already on a dispute hold until ${active.pausedUntil.toISOString()}`,
      };
    }
    return { outcome: "fresh", reason: "the broker has no active dispute hold" };
  },

  async execute(ctx: InboxLocalExecuteContext<MarkDisputedArgs>) {
    const customerId = await resolveCustomerId(ctx.tx, ctx.orgId, ctx.item);
    if (customerId === null) {
      throw new MarkDisputedRefusal("ar.mark_disputed: the broker vanished before the hold");
    }

    const result = await setArFollowUpPause(ctx.tx, {
      orgId: ctx.orgId,
      customerId,
      outcome: "dispute",
      now: ctx.now,
      decidedBy: ctx.actor.userId,
      sourceReplyId: null,
    });
    if (result.kind === "error") {
      // A `conflict` means a concurrent writer took the one-active-per-broker
      // slot twice. Throwing rolls the whole transaction back — the operator is
      // told to refresh rather than shown a hold that does not exist.
      throw new MarkDisputedRefusal(`ar.mark_disputed: ${result.reason} — ${result.error}`);
    }
    if (result.kind !== "paused" || result.pausedUntil === null) {
      // `ApproveReplyResult` also models the ACKNOWLEDGMENT shape, which writes
      // no follow-up and carries a null window. Unreachable from the "dispute"
      // outcome — and refused rather than trusted, because a null window would
      // make `observe()` compare against nothing and report a hold that is not
      // there (C-5's "throw on garbage", applied to a date).
      throw new MarkDisputedRefusal(
        "ar.mark_disputed: the ladder-hold engine returned no pause window"
      );
    }

    await logAction(
      { orgId: ctx.orgId, userId: ctx.actor.userId, email: ctx.actor.email, role: ctx.actor.role },
      {
        action: "inbox.ar.marked_disputed",
        entityType: "Customer",
        entityId: customerId,
        changes: {
          after: {
            followUpKind: result.followUpKind,
            pausedUntil: result.pausedUntil.toISOString(),
            reason: ctx.args.reason,
            expiredProposals: result.expiredProposals ?? 0,
            inboxItemId: ctx.item.id,
          },
        },
      },
      ctx.tx
    );

    return {
      effectRef: customerId,
      summary: {
        customerId,
        followUpKind: result.followUpKind,
        pausedUntil: result.pausedUntil.toISOString(),
        disputeReason: ctx.args.reason,
        expiredProposals: result.expiredProposals ?? 0,
      },
    };
  },

  /**
   * OBSERVE: the ladder is held only if a LIVE `ArFollowUp` row says so.
   *
   * The comparison instant comes from the record — the `pausedUntil` this
   * effect computed and committed — so it is an equality against this action's
   * own window, not a "some hold exists" test that would also pass for a
   * promise-to-pay somebody else recorded.
   */
  async observe(tx, orgId, _item, record): Promise<InboxObservation> {
    const customerId = record.summary.customerId;
    const expected = record.summary.pausedUntil;
    const row =
      typeof customerId === "string"
        ? await tx.arFollowUp.findFirst({
            where: { orgId, customerId, status: FOLLOW_UP_ACTIVE, kind: DISPUTE_HOLD_KIND },
            select: { id: true, pausedUntil: true },
          })
        : null;
    const changed =
      row !== null && typeof expected === "string" && row.pausedUntil.toISOString() === expected;

    return {
      changed,
      itemState: "Resolved",
      outcomeCode: changed ? "ladder_held_for_dispute" : "dispute_hold_not_observed",
      outcomeRef: row?.id ?? null,
      observedState: {
        followUpId: row?.id ?? null,
        pausedUntil: row?.pausedUntil.toISOString() ?? null,
      },
      reason: changed
        ? "an active dispute hold was read back with exactly the window this action wrote"
        : "no active dispute hold carries the window this action wrote",
    };
  },
};
