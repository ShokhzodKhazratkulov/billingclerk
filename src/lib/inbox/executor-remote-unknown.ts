/**
 * THE POST-DISPATCH AMBIGUITY TERMINAL — `Unknown`, and the send history that
 * must survive it.
 *
 * SPLIT FROM ./executor-remote.ts at the LOC ceiling, on a real seam rather than
 * a pin (`docs/ENGINEERING_STANDARDS.md`: a file at the limit gets SPLIT). That
 * module owns the HAPPY PATH sandwich — claim, stamp, send, verify, settle. This
 * one owns the single question it cannot answer: **what do you write down when
 * an irreversible call may or may not have happened?**
 *
 * THE ANSWER, in three parts:
 *
 *  1. **The command is `Unknown` and the item is `Blocked`/`Unverified`.** Never
 *     retried, never inferred successful, never inferred failed. `Unknown`'s
 *     only exit is `Reconciled`, and only on authoritative evidence
 *     (./reconcile.ts, `INBOX-FOLLOWUP: unknown-reconcile`).
 *
 *  2. **The handler's `recordOutcome` STILL RUNS — when, and only when, a
 *     dispatch was actually attempted.** This is the R7 panel's finding, and it
 *     is not a detail: the AR ladder counts `unknown` toward the 4-day cooldown
 *     and the daily blast cap (`ar-agent/outcome.ts`'s
 *     `OUTCOMES_POSSIBLY_REACHING_BROKER`). Settling an ambiguous send with NO
 *     history told the proposer nothing had happened, so it re-offered the same
 *     rung the next day and the broker was dunned twice for one delivered email.
 *     Writing the ambiguity as history suppresses the duplicate chase without
 *     ratcheting the ladder — because `unknown` is deliberately absent from the
 *     REACHING set.
 *
 *  3. **`dispatched: null` writes NOTHING.** A lost lease renewal and a claim
 *     that never returned are both provable non-sends: the irreversible call is
 *     below the line that failed. Recording history there would spend a
 *     four-day cooldown on a message that never existed — §G's first invariant,
 *     inverted, which is exactly the fabrication the R2 AR fix removed.
 *
 * The history rides the SAME transaction as the terminal flip, so a failure
 * takes both: an event without a corresponding status flip is fabricated send
 * history (`ar-agent/finalize.ts`'s `FinalizeLostRace` rule).
 */
import "server-only";

import { withOrg } from "@/lib/with-org";
import { logActionCritical } from "@/lib/audit-critical";
import { captureError } from "@/lib/observe";
import { buildInboxResultJson, type InboxActionResult } from "./action-result";
import { replayInboxResult } from "./action-replay";
import { findInboxCommandById, loadInboxItem } from "./command-rows";
import { settleInboxItem, transitionInboxCommand } from "./command-store";
import type { InboxItemState } from "./contract";
import { asItemState, auditSession, type ClaimContext } from "./executor-claim";
import type { InboxRemoteHandler } from "./actions/handler-contract";
import type { RemoteClaim, UnknownSettleOptions } from "./executor-remote-types";

export async function settleUnknown(
  ctx: ClaimContext,
  claimed: RemoteClaim,
  reason: string,
  options: UnknownSettleOptions = { clearSendLease: true, dispatched: null }
): Promise<InboxActionResult> {
  const handler = ctx.handler as InboxRemoteHandler<unknown>;
  return withOrg(ctx.input.orgId, async (tx) => {
    // SEND HISTORY FIRST, inside this transaction, on the branches where a
    // dispatch was actually attempted — see the `verified === "unknown"` call
    // site for why an ambiguous send MUST leave a trace. It rides the same
    // transaction as the terminal flip, so a failure takes both.
    if (options.dispatched !== null && handler.recordOutcome) {
      await handler.recordOutcome(tx, {
        ...options.dispatched.remoteCtx,
        effect: options.dispatched.effect,
        verified: "unknown",
      });
    }
    const { json, payload } = buildInboxResultJson(
      {
        actionKey: ctx.definition.id,
        itemId: claimed.item.id,
        resultCode: "outcome_unknown",
        reason,
      },
      null
    );
    const moved = await transitionInboxCommand(tx, {
      orgId: ctx.input.orgId,
      commandId: claimed.command.id,
      from: "Processing",
      to: "Unknown",
      resultCode: "outcome_unknown",
      resultJson: json,
      completedAt: ctx.input.now,
    });
    if (!moved.ok) {
      const fresh = await findInboxCommandById(tx, ctx.input.orgId, claimed.command.id);
      const item = await loadInboxItem(tx, ctx.input.orgId, claimed.item.id);
      return fresh
        ? replayInboxResult(
            fresh,
            { payloadHash: fresh.payloadHash, itemId: claimed.item.id },
            item ? asItemState(item.state) : null
          )
        : {
            outcome: "unknown" as const,
            commandId: claimed.command.id,
            status: "Unknown" as const,
            resultCode: "outcome_unknown" as const,
            reason,
            result: null,
            replayed: false,
            itemState: item ? asItemState(item.state) : null,
          };
    }

    const settled = await settleInboxItem(tx, {
      orgId: ctx.input.orgId,
      itemId: claimed.item.id,
      state: "Blocked",
      executionState: "Unverified",
      outcomeCode: "unknown",
      outcomeRef: null,
      observedAt: null,
      observedState: null,
      outcomeVerifiedAt: null,
      resolvedAt: null,
      blockedReason: reason,
      expectExecutionState: "Dispatched",
      clearSendLease: options.clearSendLease,
    });
    if (settled !== 1) {
      captureError(new Error("inbox item did not settle with its unknown command"), {
        scope: "inbox.remote.unknown_item_not_settled",
        extra: { orgId: ctx.input.orgId, commandId: claimed.command.id, affected: settled },
      });
    }

    await logActionCritical(
      auditSession(ctx.input),
      {
        action: "inbox.action_settled",
        entityType: "InboxItem",
        entityId: claimed.item.id,
        changes: {
          after: {
            commandId: claimed.command.id,
            actionKey: ctx.definition.id,
            status: "Unknown",
            resultCode: "outcome_unknown",
            reason,
          },
        },
      },
      tx
    );

    return {
      outcome: "unknown" as const,
      commandId: claimed.command.id,
      status: "Unknown" as const,
      resultCode: "outcome_unknown" as const,
      reason,
      result: payload,
      replayed: false,
      itemState: settled === 1 ? ("Blocked" as InboxItemState) : null,
    };
  });
}
