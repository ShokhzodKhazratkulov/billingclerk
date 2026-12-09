/**
 * THE LOCAL LANE — every non-money action, and (from R7) EVERY MONEY ACTION.
 *
 * ===========================================================================
 * THE TRANSACTION SHAPE, AND WHY IT IS NOT THE LEGACY ONE
 * ===========================================================================
 *
 *   TX 1 (the effect commit)
 *     advisory lock → InboxCommand create-or-replay → LIVE membership lock +
 *     role → item CAS (version, fingerprint, fromStates) → preconditions()
 *     re-derive → **effect()** → executionState = Effected → CRITICAL audit
 *     → ONE COMMIT
 *
 *   TX 2 (the observation)
 *     observe() the DOMAIN → command Processing→Succeeded with the observed
 *     result → item state written FROM the observation → CRITICAL audit
 *     → COMMIT
 *
 * THIS IS THE REPO'S OWN OUTSTANDING TODO, in its own words
 * (`src/lib/needs-attention/execute-command.ts:36-46`): "a local money effect
 * commits inside `handler.decide`'s own transaction, so a failure of TX B
 * (including its critical audit) can no longer roll that money back… this
 * orchestrator needs a local-transactional variant that runs dispatch inside
 * TX A." This is that variant. The legacy shape had to commit the command BEFORE
 * dispatching, because an SMTP call cannot be rolled back and a post-dispatch
 * throw must not erase the record of it. A LOCAL effect has no such constraint:
 * it is a database write in the very transaction that carries its receipt, so
 * the two commit or roll back together and there is no window between them.
 *
 * **`Unknown` IS UNREACHABLE ON THIS LANE BY CONSTRUCTION.** "Did the effect
 * happen?" is never ambiguous here: the command row and the effect share one
 * commit, so the row's EXISTENCE is the proof. A crash anywhere inside TX 1
 * leaves nothing at all — no command, no effect, no claim.
 *
 * WHY OBSERVE IS A SECOND TRANSACTION, and not folded into the first. Contract
 * §5.1 and §6: "`observe()` must run AFTER the commit: reading your own
 * uncommitted write proves nothing." An in-transaction read-back would confirm
 * every effect by construction — including one a constraint is about to reject
 * at COMMIT — which would turn observe-before-resolve into a formality. The
 * price is a real (small) window: a crash between TX 1 and TX 2 leaves a
 * committed effect WITH a committed `Processing` command and the item
 * `Processing`/`Effected`. That window is recoverable and cannot lose or double
 * a dollar: ./reconcile.ts re-runs `observe()` (a READ) and settles it, and it
 * NEVER re-runs the effect.
 *
 * A NOTE ON THE R6 BRIEF, so the divergence is not mistaken for drift: the brief
 * compressed both transactions into "ONE COMMIT". The frozen contract's own
 * diagram (§5.1) puts `observe()` in "a SEPARATE, LATER transaction; then the
 * item settles", and §6 requires the domain read to happen "in a transaction
 * AFTER the effect committed". The contract is signed and the compression is
 * unimplementable as written, so the contract wins. Everything the brief
 * demands of the effect commit — effect + receipt + audit atomic, no partial
 * state, no `Unknown` — holds exactly as specified.
 */
import "server-only";

import { withOrg } from "@/lib/with-org";
import { logActionCritical } from "@/lib/audit-critical";
import { captureError } from "@/lib/observe";
import type { Prisma } from "@prisma/client";
import {
  buildInboxResultJson,
  inboxCommandPollRef,
  type InboxActionResult,
} from "./action-result";
import { replayInboxResult } from "./action-replay";
import {
  findInboxCommandById,
  loadInboxItem,
  type InboxCommandRow,
  type InboxItemRow,
} from "./command-rows";
import {
  recordInboxEffect,
  settleInboxItem,
  transitionInboxCommand,
} from "./command-store";
import type { InboxItemState } from "./contract";
import { asItemState, auditSession, runInboxClaim, type ClaimContext } from "./executor-claim";
import { settlementFromObservation } from "./settlement";
import {
  undeclaredSummaryKeys,
  type InboxEffectResult,
  type InboxLocalHandler,
} from "./actions/handler-contract";

interface EffectedClaim {
  readonly command: InboxCommandRow;
  readonly item: InboxItemRow;
  readonly claimedFrom: InboxItemState;
  readonly effect: InboxEffectResult;
}

type Phase1 = { readonly kind: "settled"; readonly result: InboxActionResult } | ({ readonly kind: "effected" } & EffectedClaim);

export async function executeLocalInboxAction(ctx: ClaimContext): Promise<InboxActionResult> {
  const phase1 = await withOrg(ctx.input.orgId, (tx) => runEffectTransaction(tx, ctx));
  // A PHASE-1 SETTLE IS AN ANSWER TOO, AND THE GRAPH MUST HEAR IT (R10 review,
  // MED). A CAS mismatch, a terminal-state refusal, a revoked-role denial and a
  // replayed receipt all end this decision — and if the graph is not told, the
  // suspended `gate` stays suspended forever. That matters more than it looks:
  // resuming a suspended thread re-runs ONLY the pending task, so `propose` does
  // NOT re-derive (R9's measured semantics) and the thread would go on re-raising
  // its CHECKPOINTED request — the stale `expectedVersion` that caused the
  // rejection — producing a decision surface that can never succeed. Telling it
  // completes the thread; the next `startDecideThread` then derives fresh.
  const result = phase1.kind === "settled" ? phase1.result : await observeAndSettle(ctx, phase1);
  await tellDecideGraph(ctx, result);
  return result;
}

/**
 * ── R10, TX 3 (AND IT IS NOT A TRANSACTION AT ALL) ──────────────────────────
 *
 * THE EFFECT-FIRST RESUME LAW, implemented: the money committed in TX 1, the
 * observation settled it in TX 2, and only NOW — after the result the caller
 * will receive is already decided — does the graph get told what happened.
 *
 * FIVE PROPERTIES, EACH ON PURPOSE:
 *
 *  1. AFTER, NEVER BEFORE. R9 measured that a node re-runs from its top past an
 *     `interrupt()`; a graph that ran before the effect would re-run whatever it
 *     did. The graph is downstream of the money, permanently.
 *  1b. ON EVERY OUTCOME, INCLUDING A REFUSAL. See `executeLocalInboxAction`: a
 *     rejection is an answer, and a thread that never hears one never completes.
 *  2. OUTSIDE EVERY TRANSACTION. The checkpoint saver opens its own transaction
 *     per operation, so this must not sit inside a `withOrg` — hence its
 *     position here rather than inside `settleFromObservation`.
 *  3. IT CANNOT FAIL THE ACTION. Every throw is captured and swallowed. An item
 *     with no thread, a thread nobody can resume, or a checkpoint table that is
 *     down must all leave a completed decision completed. This is the R10 gate.
 *  4. NOTHING READS ITS RESULT. The caller's `InboxActionResult` was built
 *     before this ran and is not amended by it — a graph must never be able to
 *     change what a decision reports.
 *  5. CALL-TIME IMPORT. A module-scope import would put `@langchain/langgraph`
 *     (and the whole graph runtime) on the eager path of the money executor and
 *     of the route that calls it — DEFECT_LOG C-21, and C-8 for the route.
 */
async function tellDecideGraph(ctx: ClaimContext, result: InboxActionResult): Promise<void> {
  try {
    const { resumeDecideThread } = await import("@/lib/graph/graphs/decide");
    await resumeDecideThread({
      // SESSION-DERIVED ORG (INBOX_CONTRACT §12): `input.orgId` is asserted equal
      // to `input.actor.orgId` in `executeInboxAction` before anything runs, and
      // the actor's org is the one their credential resolved to.
      orgId: ctx.input.orgId,
      itemId: ctx.input.itemId,
      commandId: result.commandId,
      outcome: result.outcome,
    });
  } catch (e) {
    captureError(e, {
      scope: "inbox.local.decide_resume_failed",
      extra: { orgId: ctx.input.orgId, itemId: ctx.input.itemId, commandId: result.commandId },
    });
  }
}

// ---------------------------------------------------------------------------
// TX 1 — the effect commit
// ---------------------------------------------------------------------------

async function runEffectTransaction(
  tx: Prisma.TransactionClient,
  ctx: ClaimContext
): Promise<Phase1> {
  const claim = await runInboxClaim(tx, ctx);
  if (claim.kind === "settled") return { kind: "settled", result: claim.result };

  const handler = ctx.handler as InboxLocalHandler<unknown>;

  // THE EFFECT, inside this transaction. A throw here propagates and rolls back
  // the claim, the command row and the audit with it — which is exactly the
  // guarantee: nothing partial survives.
  const effect = await handler.execute({
    tx,
    orgId: ctx.input.orgId,
    item: claim.item,
    args: ctx.parsedArgs,
    actor: ctx.input.actor,
    commandId: claim.command.id,
    now: ctx.input.now,
  });

  // The write-path half of the reserved-key law: the registry checked what this
  // handler DECLARED, and this checks what it actually wrote. A throw here is
  // before the commit, so nothing partial survives — which is the right trade on
  // a lane where the effect is still revocable.
  const undeclared = undeclaredSummaryKeys(handler.summaryKeys, effect.summary);
  if (undeclared.length > 0) {
    throw new Error(
      `${ctx.definition.id}: effect summary carries undeclared keys (${undeclared.join(", ")}) — ` +
        `they were never checked against the receipt's reserved field names`
    );
  }

  // The DURABLE EFFECT RECORD, written in the same transaction as the effect.
  // It is what lets ./reconcile.ts call this handler's own `observe()` with
  // byte-identical inputs if this process dies before TX 2 — the alternative
  // being a reconciler-only observation path, i.e. a second implementation of
  // "did it happen" that can drift from the first.
  const { json: recordJson } = buildInboxResultJson(
    {
      actionKey: ctx.definition.id,
      itemId: claim.item.id,
      resultCode: "processing",
      effectRef: effect.effectRef,
    },
    effect.summary
  );
  const recorded = await recordInboxEffect(tx, {
    orgId: ctx.input.orgId,
    commandId: claim.command.id,
    resultJson: recordJson,
    effectRef: effect.effectRef,
  });
  if (recorded !== 1) {
    throw new Error(
      `inbox local effect could not record its receipt on command ${claim.command.id} (affected ${recorded})`
    );
  }

  // The item is now `Processing`/`Effected`: a durable statement that the effect
  // committed and only the observation is outstanding. It is what ./reconcile.ts
  // keys on if this process dies before TX 2.
  const marked = await tx.inboxItem.updateMany({
    where: {
      orgId: ctx.input.orgId,
      id: claim.item.id,
      state: "Processing",
      executionState: "Dispatched",
    },
    data: { executionState: "Effected" },
  });
  if (marked.count !== 1) {
    // Nothing else may write this row inside this transaction, so a zero here is
    // an assumption failure, not a race — and continuing would report an effect
    // whose progress marker this transaction did not write.
    throw new Error(
      `inbox local effect could not mark item ${claim.item.id} as Effected (affected ${marked.count})`
    );
  }

  // CRITICAL, fail-CLOSED (`audit-critical.ts` has no savepoint on purpose): if
  // this throws, the whole transaction — INCLUDING THE EFFECT — rolls back. For
  // a money action that is the entire point: no dollar moves without its receipt.
  const exposure = handler.exposure(claim.item);
  await logActionCritical(
    auditSession(ctx.input),
    {
      action: "inbox.action_effected",
      entityType: "InboxItem",
      entityId: claim.item.id,
      changes: {
        after: {
          commandId: claim.command.id,
          actionKey: ctx.definition.id,
          actionVersion: ctx.definition.version,
          effectLocality: "local",
          mutatesMoney: ctx.definition.mutatesMoney,
          mutates: ctx.definition.mutates.join(","),
          effectRef: effect.effectRef,
          // NULL stays NULL (C-5): "no exposure is derivable" is a finding, not
          // a zero.
          exposureCents: exposure.cents,
          exposureBasis: exposure.basis,
          actorChannel: ctx.input.actor.channel,
          role: ctx.input.actor.role,
        },
      },
    },
    tx
  );

  return { kind: "effected", command: claim.command, item: claim.item, claimedFrom: claim.claimedFrom, effect };
}

// ---------------------------------------------------------------------------
// TX 2 — the observation
// ---------------------------------------------------------------------------

async function observeAndSettle(ctx: ClaimContext, phase: EffectedClaim): Promise<InboxActionResult> {
  try {
    return await withOrg(ctx.input.orgId, (tx) => settleFromObservation(tx, ctx, phase));
  } catch (e) {
    // The effect and its receipt are COMMITTED; only the observation failed.
    // Claiming success would assert an outcome nothing read back, and claiming
    // failure would deny an effect that demonstrably happened. The honest answer
    // is "in flight" (202) with the reconciler owning it.
    captureError(e, {
      scope: "inbox.local.observe_failed",
      extra: { orgId: ctx.input.orgId, commandId: phase.command.id, itemId: phase.item.id },
    });
    return {
      outcome: "processing",
      commandId: phase.command.id,
      status: "Processing",
      resultCode: "processing",
      pollRef: inboxCommandPollRef(phase.command.id),
      result: null,
      replayed: false,
      itemState: "Processing",
    };
  }
}

async function settleFromObservation(
  tx: Prisma.TransactionClient,
  ctx: ClaimContext,
  phase: EffectedClaim
): Promise<InboxActionResult> {
  const handler = ctx.handler as InboxLocalHandler<unknown>;
  const observation = await handler.observe(tx, ctx.input.orgId, phase.item, {
    commandId: phase.command.id,
    effectRef: phase.effect.effectRef,
    summary: phase.effect.summary,
  });
  const settlement = settlementFromObservation(observation, phase.claimedFrom, ctx.input.now);

  const { json, payload } = buildInboxResultJson(
    {
      actionKey: ctx.definition.id,
      itemId: phase.item.id,
      resultCode: settlement.resultCode,
      effectRef: phase.effect.effectRef,
      outcomeCode: settlement.outcomeCode,
      outcomeVerified: settlement.outcomeVerified,
      reason: settlement.driftReason,
    },
    phase.effect.summary
  );

  const moved = await transitionInboxCommand(tx, {
    orgId: ctx.input.orgId,
    commandId: phase.command.id,
    from: "Processing",
    to: "Succeeded",
    resultCode: settlement.resultCode,
    resultJson: json,
    effectRef: phase.effect.effectRef,
    completedAt: ctx.input.now,
  });
  if (!moved.ok) {
    // Realistically the reconciler settled it first (this is its rule 3 window).
    // Its stored result is authoritative: replay that row rather than asserting
    // an outcome over the top of a terminal one, and leave the item alone.
    const fresh = await findInboxCommandById(tx, ctx.input.orgId, phase.command.id);
    const current = await loadInboxItem(tx, ctx.input.orgId, phase.item.id);
    captureError(new Error("inbox local command lost its settle CAS"), {
      scope: "inbox.local.settle_lost_cas",
      extra: { orgId: ctx.input.orgId, commandId: phase.command.id, reason: moved.reason },
    });
    return fresh
      ? replayInboxResult(
          fresh,
          { payloadHash: fresh.payloadHash, itemId: phase.item.id },
          current ? asItemState(current.state) : null
        )
      : {
          outcome: "unknown",
          commandId: phase.command.id,
          status: "Unknown",
          resultCode: "outcome_unknown",
          reason: "the effect committed, but this command lost its settle CAS and could not be re-read",
          result: null,
          replayed: false,
          itemState: current ? asItemState(current.state) : null,
        };
  }

  const settled = await settleInboxItem(tx, {
    orgId: ctx.input.orgId,
    itemId: phase.item.id,
    state: settlement.itemState,
    executionState: settlement.executionState,
    outcomeCode: settlement.outcomeCode,
    outcomeRef: settlement.outcomeRef,
    observedAt: ctx.input.now,
    observedState: observation.observedState,
    outcomeVerifiedAt: settlement.outcomeVerifiedAt,
    resolvedAt: settlement.resolvedAt,
    blockedReason: null,
    driftReason: settlement.driftReason,
    // The item must still be the `Processing`/`Effected` row THIS command left.
    expectExecutionState: "Effected",
  });
  if (settled !== 1) {
    // The command IS terminal (its CAS won above), so the caller's result
    // stands — but the queue now shows something other than what the command
    // says happened. A real divergence, and never silent.
    captureError(new Error("inbox item did not settle with its command"), {
      scope: "inbox.local.item_not_settled",
      extra: {
        orgId: ctx.input.orgId,
        commandId: phase.command.id,
        itemId: phase.item.id,
        affected: settled,
        intendedState: settlement.itemState,
      },
    });
  }

  await logActionCritical(
    auditSession(ctx.input),
    {
      action: "inbox.action_settled",
      entityType: "InboxItem",
      entityId: phase.item.id,
      changes: {
        after: {
          commandId: phase.command.id,
          actionKey: ctx.definition.id,
          status: "Succeeded",
          resultCode: settlement.resultCode,
          outcomeVerified: settlement.outcomeVerified,
          outcomeCode: settlement.outcomeCode,
          itemState: settlement.itemState,
          effectRef: phase.effect.effectRef,
        },
      },
    },
    tx
  );

  return {
    outcome: "succeeded",
    commandId: phase.command.id,
    status: "Succeeded",
    resultCode: settlement.resultCode,
    outcomeVerified: settlement.outcomeVerified,
    effectRef: phase.effect.effectRef,
    result: payload,
    replayed: false,
    itemState: settled === 1 ? settlement.itemState : null,
  };
}
