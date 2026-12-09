/**
 * THE REMOTE LANE — the claim / stamp / send / verify / settle sandwich, ported
 * rather than reinvented.
 *
 *   TX A   claim + `InboxCommand` Processing + send lease + CRITICAL audit
 *   TX A2  ONE STATEMENT: stamp `dispatchedAt`.  **stamped !== 1 ⇒ STOP.**
 *   (lease renew, exact-equality CAS, immediately before the irreversible call)
 *   ——     execute()        — OUTSIDE any transaction
 *   ——     verifyOutcome()  — OUTSIDE any transaction
 *   TX B   recordOutcome() → command → terminal → observe() → item → CRITICAL audit
 *
 * WHY THIS LANE EXISTS AT ALL: **you cannot put an irreversible SMTP call inside
 * a database transaction.** That single fact is the entire justification, and it
 * is why the lane is scoped to exactly one action (the dunning send, R8). Every
 * other action — including every money action — belongs on ./executor-local.ts,
 * where the effect and its receipt share one commit.
 *
 * THE THREE MEASURED GUARDS, carried over verbatim because each one was paid for:
 *
 *  1. **`stamped !== 1` STOPS THE DISPATCH.** Between TX A's commit and TX A2 a
 *     reconciler sweep may legally terminalize this row (`Processing` with
 *     `dispatchedAt` null = provably never dispatched) and RELEASE the item.
 *     MEASURED on the pre-fix legacy code, which discarded this count: the
 *     effect ran anyway, the caller was told `never_dispatched`, and the
 *     released item was decidable again — **one click, two effects**. Branching
 *     on the count is the whole fix (`needs-attention/execute-command.ts:281-296`).
 *  2. **The lease match is EXACT EQUALITY, never `gte`.** A `gte` predicate lets
 *     two senders both believe they hold the lease
 *     (`ar-agent/send-dispatch.ts:162`).
 *  3. **A lost settle CAS THROWS, so `recordOutcome`'s event rows roll back with
 *     it** (`ar-agent/finalize.ts:196-205`'s `FinalizeLostRace`). Events without
 *     a corresponding status flip are fabricated send history.
 *
 * NO REMOTE HANDLER SHIPS IN R6. The lane is proven by a fake remote handler in
 * `executor-remote.db.test.ts`, against real Postgres — a lane whose first real
 * execution is in production is DEFECT_LOG C-20.
 */
import "server-only";

import { withOrg } from "@/lib/with-org";
import { logActionCritical } from "@/lib/audit-critical";
import { captureError } from "@/lib/observe";
import type { Prisma } from "@prisma/client";
import { buildInboxResultJson, type InboxActionResult } from "./action-result";
import { replayInboxResult } from "./action-replay";
import { findInboxCommandById, loadInboxItem } from "./command-rows";
import {
  markInboxCommandDispatched,
  renewInboxSendLease,
  settleInboxItem,
  transitionInboxCommand,
} from "./command-store";
import { asItemState, auditSession, runInboxClaim, type ClaimContext } from "./executor-claim";
import { settlementFromObservation } from "./settlement";
// The post-dispatch ambiguity terminal lives next door — see its header for why
// an ambiguous send must still write history.
import { settleUnknown } from "./executor-remote-unknown";
import type { RemoteClaim } from "./executor-remote-types";
import {
  isInboxVerifiedOutcome,
  undeclaredSummaryKeys,
  type InboxEffectResult,
  type InboxRemoteExecuteContext,
  type InboxRemoteHandler,
  type InboxVerifiedOutcome,
} from "./actions/handler-contract";

/** How long a claim owns the row before reconcile may interpret it. Reconcile
 *  writes NOTHING to a row whose lease has not expired — a live lease means a
 *  sender process still owns it (contract §5.2, the anti-fabrication rule). */
export const INBOX_SEND_LEASE_MS = 5 * 60_000;

/** A lost settle CAS. Named so the rollback it causes is legible in a stack
 *  trace: it is what keeps `recordOutcome`'s rows from outliving the status flip
 *  they belong to. */
export class InboxFinalizeLostRaceError extends Error {
  readonly commandId: string;
  constructor(commandId: string) {
    super(`inbox remote command ${commandId} lost its settle CAS`);
    this.name = "InboxFinalizeLostRaceError";
    this.commandId = commandId;
  }
}

export async function executeRemoteInboxAction(ctx: ClaimContext): Promise<InboxActionResult> {
  const claimed = await withOrg(ctx.input.orgId, (tx) => runClaimTransaction(tx, ctx));
  if ("result" in claimed) return claimed.result;

  // The crash matrix's interleaving point (`InboxExecutorHooks`) — `undefined`
  // on every production path. It is what makes the window below enterable
  // deterministically on a real database instead of only in a mock.
  if (ctx.hooks.afterClaimCommit) await ctx.hooks.afterClaimCommit();

  // TX A2 — its OWN one-statement transaction, committed immediately before the
  // irreversible call. Stamped inside TX A it would be true for every claimed
  // command and could prove nothing; stamped after the send it would be false
  // for exactly the crashes it exists to describe.
  const stamped = await withOrg(ctx.input.orgId, (tx) =>
    markInboxCommandDispatched(tx, ctx.input.orgId, claimed.command.id, ctx.input.now)
  );
  if (stamped !== 1) return notDispatched(ctx, claimed, stamped);

  return dispatchVerifyAndSettle(ctx, claimed);
}

// ---------------------------------------------------------------------------
// TX A
// ---------------------------------------------------------------------------

async function runClaimTransaction(
  tx: Prisma.TransactionClient,
  ctx: ClaimContext
): Promise<RemoteClaim | { result: InboxActionResult }> {
  const claim = await runInboxClaim(tx, ctx);
  if (claim.kind === "settled") return { result: claim.result };

  // A refusal to write this receipt rolls TX A back: no command, no claim, no
  // lease, and therefore nothing to send.
  await logActionCritical(
    auditSession(ctx.input),
    {
      action: "inbox.action_claimed",
      entityType: "InboxItem",
      entityId: claim.item.id,
      changes: {
        after: {
          commandId: claim.command.id,
          actionKey: ctx.definition.id,
          effectLocality: "remote",
          sendLeaseExpiresAt: ctx.sendLease?.toISOString() ?? null,
          actorChannel: ctx.input.actor.channel,
          role: ctx.input.actor.role,
        },
      },
    },
    tx
  );

  return { command: claim.command, item: claim.item, claimedFrom: claim.claimedFrom };
}

/**
 * The dispatch stamp affected no row: this command is no longer the `Processing`
 * row it was claimed as, so NOTHING may be dispatched. The honest answer is
 * whatever the winner wrote, so the row is re-read and its stored terminal
 * result replayed — typically the reconciler's `Rejected`/`never_dispatched`,
 * which is `retryable` and maps to 409.
 */
async function notDispatched(
  ctx: ClaimContext,
  claimed: RemoteClaim,
  affected: number
): Promise<InboxActionResult> {
  captureError(new Error("inbox remote command lost its dispatch stamp"), {
    scope: "inbox.remote.dispatch_lost_cas",
    extra: { orgId: ctx.input.orgId, commandId: claimed.command.id, affected },
  });
  return withOrg(ctx.input.orgId, async (tx) => {
    const fresh = await findInboxCommandById(tx, ctx.input.orgId, claimed.command.id);
    const item = await loadInboxItem(tx, ctx.input.orgId, claimed.item.id);
    const itemState = item ? asItemState(item.state) : null;
    return fresh
      ? replayInboxResult(fresh, { payloadHash: fresh.payloadHash, itemId: claimed.item.id }, itemState)
      : {
          outcome: "unknown",
          commandId: claimed.command.id,
          status: "Unknown",
          resultCode: "outcome_unknown",
          reason:
            "the command was no longer dispatchable and its row could not be re-read; " +
            "no effect was dispatched by this request",
          result: null,
          replayed: false,
          itemState,
        };
  });
}

// ---------------------------------------------------------------------------
// Send + verify + TX B
// ---------------------------------------------------------------------------

async function dispatchVerifyAndSettle(
  ctx: ClaimContext,
  claimed: RemoteClaim
): Promise<InboxActionResult> {
  const handler = ctx.handler as InboxRemoteHandler<unknown>;
  const remoteCtx: InboxRemoteExecuteContext<unknown> = {
    orgId: ctx.input.orgId,
    item: claimed.item,
    args: ctx.parsedArgs,
    actor: ctx.input.actor,
    commandId: claimed.command.id,
    now: ctx.input.now,
  };

  // Renew the lease on an EXACT-equality CAS immediately before the send. A
  // count of 0 means this process no longer owns the row, and a process that
  // does not own the row may not send.
  //
  // ⚠️ THE RENEWAL USES THE WALL CLOCK, NOT THE REQUEST'S `now`, AND THAT IS THE
  // WHOLE POINT — `ar-agent/send-dispatch.ts` does the same for the same reason:
  // **a renewal that does not move the instant is not a renewal.** Every other
  // timestamp in this executor comes from the single injected `now` (one clock
  // per action), and reusing it here would rewrite the lease to the value it
  // already held: a no-op that TYPE-CHECKS, returns count 1, and looks correct.
  // The consequence is measurable rather than theoretical: `INBOX_SEND_LEASE_MS`
  // is 5 minutes and `INBOX_COMMAND_STUCK_MS` is 10, so a legitimate but slow
  // sender — a provider taking minutes to answer — would have a lease frozen at
  // claim time, already expired by the moment the sweep became eligible to look
  // at it, and the reconciler would write `Unknown` over a send that was still
  // in flight (rolling back its history in the process). The lease exists to say
  // "a sender still owns this row"; it can only say that if it keeps moving.
  if (ctx.sendLease !== null) {
    const renewed = await withOrg(ctx.input.orgId, (tx) =>
      renewInboxSendLease(tx, {
        orgId: ctx.input.orgId,
        itemId: claimed.item.id,
        expectedLease: ctx.sendLease as Date,
        nextLease: new Date(Date.now() + INBOX_SEND_LEASE_MS),
      })
    );
    if (renewed !== 1) {
      // NOTHING was sent — the send is below this line. It is still `Unknown`
      // rather than a clean refusal, because the row is demonstrably not this
      // process's any more and another sender may be mid-flight on it; a
      // `Rejected` here would release an item somebody else is sending.
      //
      // AND IT DOES NOT CLEAR THE LEASE. Clearing a lease this process has just
      // proven it does not hold is the anti-fabrication rule inverted: it would
      // hand the row to the next sweep while its real owner is still working.
      return settleUnknown(
        ctx,
        claimed,
        "the send lease could not be renewed; the row is owned by another sender and nothing was dispatched",
        // NO EFFECT RECORD: the send is below this line, so nothing was
        // dispatched and there is no history to write. Recording one here would
        // spend a cooldown on a message that provably never left.
        { clearSendLease: false, dispatched: null }
      );
    }
  }

  let effect: InboxEffectResult;
  try {
    effect = await handler.execute(remoteCtx);
  } catch (e) {
    // A throw from an irreversible call is AMBIGUOUS: the provider may have
    // accepted it and failed afterwards. `Unknown`, never `Failed`.
    captureError(e, {
      scope: "inbox.remote.execute_threw",
      extra: { orgId: ctx.input.orgId, commandId: claimed.command.id },
    });
    // No effect VALUE exists — `execute` threw before returning one — so there
    // is nothing to key send history to. Unavoidable, and the honest answer:
    // the command is `Unknown`, the item is `Blocked` and visible.
    return settleUnknown(ctx, claimed, "the remote dispatch threw; the outcome is not known");
  }

  // The write-path half of the reserved-key law. On THIS lane the send has
  // already happened, so an undeclared key is stripped and reported rather than
  // thrown over — losing the receipt of a completed send to punish a naming
  // mistake would be the worse failure by a wide margin.
  const undeclared = undeclaredSummaryKeys(handler.summaryKeys, effect.summary);
  if (undeclared.length > 0) {
    captureError(new Error("inbox remote effect summary carried undeclared keys"), {
      scope: "inbox.remote.undeclared_summary_keys",
      extra: { commandId: claimed.command.id, actionKey: ctx.definition.id, undeclared },
    });
    const pruned: Record<string, string | number | boolean | null> = {};
    for (const key of handler.summaryKeys) {
      if (key in effect.summary) pruned[key] = effect.summary[key];
    }
    effect = { ...effect, summary: pruned };
  }

  let verified: InboxVerifiedOutcome;
  try {
    const raw = await handler.verifyOutcome({ ...remoteCtx, effect });
    verified = isInboxVerifiedOutcome(raw) ? raw : "unknown";
  } catch (e) {
    captureError(e, {
      scope: "inbox.remote.verify_threw",
      extra: { orgId: ctx.input.orgId, commandId: claimed.command.id },
    });
    verified = "unknown";
  }
  if (verified === "unknown") {
    // ⚠️ THE EFFECT IS PASSED, AND THAT IS THE WHOLE POINT OF THIS BRANCH.
    //
    // MEASURED CONSEQUENCE of not passing it (R7 panel finding, 2026-08-19): an
    // ambiguous send is one whose bytes MAY have reached the customer, and the
    // AR ladder counts `unknown` toward BOTH the 4-day cooldown and the daily
    // blast cap (`ar-agent/outcome.ts`: `OUTCOMES_POSSIBLY_REACHING_BROKER =
    // ["accepted", "unknown"]`). Settling with no history at all told the
    // proposer nothing had happened — so it re-offered the SAME rung the next
    // day and the broker got dunned twice for one delivered email.
    //
    // So the handler's `recordOutcome` runs here too, inside the settle
    // transaction, with `verified: "unknown"`. It writes the ambiguity as
    // history rather than writing an outcome nobody observed: `unknown` is a
    // legal `DunningEvent.outcome` and it is NOT in the reaching set, so it
    // suppresses a duplicate chase without ratcheting the ladder.
    return settleUnknown(
      ctx,
      claimed,
      "the provider read-back could not establish the outcome",
      { clearSendLease: true, dispatched: { remoteCtx, effect } }
    );
  }

  try {
    return await withOrg(ctx.input.orgId, (tx) =>
      settleRemote(tx, ctx, claimed, remoteCtx, effect, verified)
    );
  } catch (e) {
    if (e instanceof InboxFinalizeLostRaceError) {
      // TX B rolled back — INCLUDING any rows `recordOutcome` wrote, which is
      // the point. Answer from the winner's row.
      return withOrg(ctx.input.orgId, async (tx) => {
        const fresh = await findInboxCommandById(tx, ctx.input.orgId, claimed.command.id);
        const item = await loadInboxItem(tx, ctx.input.orgId, claimed.item.id);
        const itemState = item ? asItemState(item.state) : null;
        return fresh
          ? replayInboxResult(fresh, { payloadHash: fresh.payloadHash, itemId: claimed.item.id }, itemState)
          : {
              outcome: "unknown" as const,
              commandId: claimed.command.id,
              status: "Unknown" as const,
              resultCode: "outcome_unknown" as const,
              reason: "the effect was dispatched, but this command lost its settle CAS",
              result: null,
              replayed: false,
              itemState,
            };
      });
    }
    throw e;
  }
}

async function settleRemote(
  tx: Prisma.TransactionClient,
  ctx: ClaimContext,
  claimed: RemoteClaim,
  remoteCtx: InboxRemoteExecuteContext<unknown>,
  effect: InboxEffectResult,
  verified: InboxVerifiedOutcome
): Promise<InboxActionResult> {
  const handler = ctx.handler as InboxRemoteHandler<unknown>;

  // Send history FIRST, inside this transaction, so it dies with a lost CAS.
  if (handler.recordOutcome) {
    await handler.recordOutcome(tx, { ...remoteCtx, effect, verified });
  }

  const succeeded = verified === "sent";
  const observation = succeeded
    ? await handler.observe(tx, ctx.input.orgId, claimed.item, {
        commandId: claimed.command.id,
        effectRef: effect.effectRef,
        summary: effect.summary,
      })
    : null;
  const settlement = observation
    ? settlementFromObservation(observation, claimed.claimedFrom, ctx.input.now)
    : null;

  const resultCode = settlement?.resultCode ?? "effect_failed";
  const { json, payload } = buildInboxResultJson(
    {
      actionKey: ctx.definition.id,
      itemId: claimed.item.id,
      resultCode,
      effectRef: effect.effectRef,
      outcomeCode: settlement?.outcomeCode ?? verified,
      outcomeVerified: settlement?.outcomeVerified ?? false,
      reason: succeeded ? (settlement?.driftReason ?? null) : `the provider reported "${verified}"`,
    },
    effect.summary
  );

  const moved = await transitionInboxCommand(tx, {
    orgId: ctx.input.orgId,
    commandId: claimed.command.id,
    from: "Processing",
    to: succeeded ? "Succeeded" : "Failed",
    resultCode,
    resultJson: json,
    effectRef: effect.effectRef,
    providerAttemptRef: effect.providerAttemptRef ?? null,
    completedAt: ctx.input.now,
  });
  if (!moved.ok) throw new InboxFinalizeLostRaceError(claimed.command.id);

  const settled = await settleInboxItem(tx, {
    orgId: ctx.input.orgId,
    itemId: claimed.item.id,
    state: settlement?.itemState ?? "Blocked",
    executionState: settlement?.executionState ?? "Failed",
    outcomeCode: settlement?.outcomeCode ?? verified,
    outcomeRef: settlement?.outcomeRef ?? effect.providerAttemptRef ?? null,
    observedAt: observation ? ctx.input.now : null,
    observedState: observation?.observedState ?? null,
    outcomeVerifiedAt: settlement?.outcomeVerifiedAt ?? null,
    resolvedAt: settlement?.resolvedAt ?? null,
    blockedReason: succeeded ? null : `the send was verified as "${verified}"`,
    driftReason: settlement?.driftReason ?? null,
    expectExecutionState: "Dispatched",
    clearSendLease: true,
  });
  if (settled !== 1) {
    captureError(new Error("inbox item did not settle with its remote command"), {
      scope: "inbox.remote.item_not_settled",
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
          status: succeeded ? "Succeeded" : "Failed",
          resultCode,
          verifiedOutcome: verified,
          providerAttemptRef: effect.providerAttemptRef ?? null,
        },
      },
    },
    tx
  );

  if (!succeeded) {
    return {
      outcome: "failed",
      commandId: claimed.command.id,
      status: "Failed",
      resultCode: "effect_failed",
      reason: `the send was verified as "${verified}"`,
      result: payload,
      replayed: false,
      itemState: settled === 1 ? "Blocked" : null,
    };
  }

  return {
    outcome: "succeeded",
    commandId: claimed.command.id,
    status: "Succeeded",
    resultCode: settlement?.resultCode ?? "ok_unverified",
    outcomeVerified: settlement?.outcomeVerified ?? false,
    effectRef: effect.effectRef,
    result: payload,
    replayed: false,
    itemState: settled === 1 ? (settlement?.itemState ?? null) : null,
  };
}
