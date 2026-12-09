/**
 * `reconcileInboxCommands` — the recovery half of the executor.
 *
 * Contract §2: a command "never remains indefinitely `Processing` and never
 * implicitly re-invokes an effect". Nothing in-process can close a window a
 * process death opens, so this module owns it. THREE RULES, one per shape a
 * stuck `Processing` row can have, and the fact that separates them is
 * `effectLocality` — recorded on the ROW at claim time, never inferred from the
 * catalog at read time.
 *
 * ── RULE 1 · LOCAL, `Processing` ────────────────────────────────────────────
 * **The effect COMMITTED.** It shares a transaction with this very row, so the
 * row's existence IS the proof — there is no ambiguity to resolve and `Unknown`
 * is unreachable. What is outstanding is the OBSERVATION. This sweep therefore
 * re-runs the handler's own `observe()` (a READ) against the durable effect
 * record stored in `resultJson`, and settles the item from it exactly as the
 * live path would. **It NEVER re-runs `execute()`.** There is no code path here
 * that calls it.
 *
 * ── RULE 2 · REMOTE, `Processing`, `dispatchedAt IS NULL` ───────────────────
 * The process died BEFORE the irreversible call. No effect was attempted —
 * that is what the missing stamp PROVES (`markInboxCommandDispatched`'s own
 * one-statement transaction exists to make this provable). Terminal
 * `Rejected`/`never_dispatched`, and the item is RELEASED back to `Open` so the
 * work reappears rather than being silently lost.
 *
 * ── RULE 3 · REMOTE, `Processing`, `dispatchedAt` set ───────────────────────
 * An effect MAY have happened and nothing here can prove otherwise. `Unknown`,
 * item `Blocked`/`Unverified`. **Never retried, never inferred successful,
 * never inferred failed.** `Unknown`'s only exit is `Reconciled`, on a
 * handler's own authoritative read-back.
 *
 * **INBOX-FOLLOWUP: unknown-reconcile** — that exit is NOT implemented, and the
 * comment this replaces was wrong about why: it deferred the work to "the R8
 * send handler", but `ar.send_dunning` shipped in R7 and it is the only remote
 * action there will be. So the gap is real and current, not pending an absent
 * dependency. What is missing is a SECOND sweep — a driver query over terminal
 * `Unknown` commands, re-querying the provider ledger by `sendId` and moving
 * the row to `Reconciled` when it can finally say. It is deliberately out of
 * R7's scope because it needs its own crash matrix (a reconciler that can flip
 * a terminal state is a new way to fabricate an outcome), and because R7 closed
 * the consequence that actually hurt: an ambiguous send now writes its
 * `DunningEvent` history inside the settle transaction, so the AR ladder's
 * cooldown and blast cap already suppress the duplicate chase. Until the sweep
 * lands, `Unknown` rows are COUNTED and left untouched — visible, never silent.
 *
 * ── THE LEASE IS THE ANTI-FABRICATION RULE ──────────────────────────────────
 * **Reconcile writes NOTHING to a row whose send lease has not expired**
 * (contract §5.2). A live lease means a sender process still owns the row, and a
 * sweep that terminalized it would be inventing a failure for work that is
 * currently succeeding.
 *
 * ── SHAPE ───────────────────────────────────────────────────────────────────
 * One bounded batch, oldest first, read in ONE short transaction; each row's
 * writes in their own short transaction; every write CAS-guarded on the state
 * the row was read in, so two overlapping sweeps produce one transition. No
 * network I/O inside any transaction — `withOrg` caps a transaction at 15s, and
 * a sweep that spent that budget inside one would destroy the oldest rows in
 * every pass, starving them forever.
 */
import "server-only";

import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import { logActionCritical } from "@/lib/audit-critical";
import { systemActor } from "@/lib/audit";
import type { Prisma } from "@prisma/client";
import { buildInboxResultJson, parseInboxResultJson } from "./action-result";
import {
  findInboxCommandById,
  findInboxCommandsInStatusSince,
  loadInboxItem,
  type InboxCommandRow,
  type InboxItemRow,
} from "./command-rows";
import {
  settleInboxItem,
  transitionInboxCommand,
} from "./command-store";
import { settlementFromObservation } from "./settlement";
import { resolveInboxAction } from "./executor-claim";
import { ITEM_STATES, type InboxItemState } from "./contract";
import type { InboxSummary } from "./actions/handler-contract";

/**
 * How long a `Processing` command may legitimately be in flight before the sweep
 * may interpret it. `withOrg` caps one transaction at 15s and a remote action is
 * three of those plus a provider call; ten minutes is an order of magnitude
 * above that. The CAS is the real guard — this bound is the second belt.
 */
export const INBOX_COMMAND_STUCK_MS = 10 * 60_000;

/** Maximum commands touched per sweep. A sweep, never a scan. */
export const INBOX_RECONCILE_BATCH = 50;

export interface InboxReconcileOptions {
  readonly stuckMs?: number;
  readonly batchSize?: number;
  readonly resolve?: typeof resolveInboxAction;
}

export interface InboxReconcileSummary {
  /** LOCAL rows whose committed effect was observed and settled (rule 1). */
  readonly observedAndSettled: number;
  /** REMOTE rows proven never dispatched; item released (rule 2). */
  readonly terminatedNeverDispatched: number;
  /** REMOTE rows that may have dispatched (rule 3). */
  readonly movedToUnknown: number;
  /** Rows left alone because a sender still holds the item's lease. */
  readonly leaseHeld: number;
  /** Rows this pass could not transition: handler gone, item gone, row moved
   *  under the sweep, or the row's own transaction threw. */
  readonly skipped: number;
}

const EMPTY: InboxReconcileSummary = {
  observedAndSettled: 0,
  terminatedNeverDispatched: 0,
  movedToUnknown: 0,
  leaseHeld: 0,
  skipped: 0,
};

/** A system actor: an accountant reading the audit trail must be able to tell a
 *  cron transition from a person's decision. */
const RECONCILER_LABEL = "inbox-reconcile";

export async function reconcileInboxCommands(
  orgId: string,
  now: Date,
  options: InboxReconcileOptions = {}
): Promise<InboxReconcileSummary> {
  const stuckMs = options.stuckMs ?? INBOX_COMMAND_STUCK_MS;
  const batchSize = options.batchSize ?? INBOX_RECONCILE_BATCH;
  const olderThan = new Date(now.getTime() - stuckMs);

  const processing = await withOrg(orgId, (tx) =>
    findInboxCommandsInStatusSince(tx, orgId, "Processing", olderThan, batchSize)
  );

  let summary = EMPTY;
  for (const command of processing) {
    summary = merge(
      summary,
      await isolateRow(command.id, () => reconcileOne(orgId, command, now, options))
    );
  }
  return summary;
}

async function reconcileOne(
  orgId: string,
  command: InboxCommandRow,
  now: Date,
  options: InboxReconcileOptions
): Promise<Partial<InboxReconcileSummary>> {
  return withOrg(orgId, async (tx) => {
    const item = await loadInboxItem(tx, orgId, command.itemId);
    if (!item) return { skipped: 1 };

    // THE ANTI-FABRICATION RULE, before any classification.
    if (item.sendLeaseExpiresAt !== null && item.sendLeaseExpiresAt.getTime() > now.getTime()) {
      return { leaseHeld: 1 };
    }

    if (command.effectLocality === "local") return reconcileLocal(tx, orgId, command, item, now, options);
    return reconcileRemote(tx, orgId, command, now);
  });
}

// ---------------------------------------------------------------------------
// Rule 1 — LOCAL: observe and settle, never re-execute
// ---------------------------------------------------------------------------

async function reconcileLocal(
  tx: Prisma.TransactionClient,
  orgId: string,
  command: InboxCommandRow,
  item: InboxItemRow,
  now: Date,
  options: InboxReconcileOptions
): Promise<Partial<InboxReconcileSummary>> {
  if (item.executionState !== "Effected" || item.state !== "Processing") {
    // The item is not where a crashed local effect leaves it. Something else
    // owns this row; the sweep does not guess.
    return { skipped: 1 };
  }

  const resolve = options.resolve ?? resolveInboxAction;
  const resolved = resolve(command.actionKey);
  if (!resolved.ok) {
    captureError(new Error("inbox reconcile found a command with no handler"), {
      scope: "inbox.reconcile.handler_missing",
      extra: { orgId, commandId: command.id, actionKey: command.actionKey },
    });
    return { skipped: 1 };
  }

  const summary = parseInboxResultJson(command.resultJson);
  if (summary !== null && summary.resultTruncated === true) {
    // The effect record was REFUSED at write time (too large, or not a flat
    // scalar map), so the handler's own keys are absent and `observe()` would be
    // reading a record its effect never wrote — a read-back that can only report
    // "unchanged", which would look identical to a genuine domain contradiction.
    // Settle it as UNVERIFIED with the truthful reason instead of laundering the
    // gap through an observation, and raise it: a handler whose summary does not
    // fit the 8 KiB law is a bug in that handler, not a queue state.
    captureError(new Error("inbox reconcile found a TRUNCATED effect record"), {
      scope: "inbox.reconcile.truncated_effect_record",
      extra: { orgId, commandId: command.id, actionKey: command.actionKey },
    });
    return settleUnobservable(
      tx,
      orgId,
      command,
      item,
      now,
      "the effect record was refused at write time (too large or not a flat scalar map), " +
        "so the committed effect cannot be observed from it"
    );
  }
  if (summary === null) {
    // The effect record is written in the SAME transaction as the effect, so a
    // committed effect without one should be impossible. Report rather than
    // invent an observation from nothing.
    captureError(new Error("inbox reconcile found an effected command with no effect record"), {
      scope: "inbox.reconcile.missing_effect_record",
      extra: { orgId, commandId: command.id },
    });
    return { skipped: 1 };
  }

  const observation = await resolved.handler.observe(tx, orgId, item, {
    commandId: command.id,
    effectRef: command.effectRef,
    summary: summary as InboxSummary,
  });
  const settlement = settlementFromObservation(observation, claimedFrom(command), now);

  const { json } = buildInboxResultJson(
    {
      actionKey: command.actionKey,
      itemId: command.itemId,
      resultCode: settlement.resultCode,
      effectRef: command.effectRef,
      outcomeCode: settlement.outcomeCode,
      outcomeVerified: settlement.outcomeVerified,
      reason: settlement.driftReason,
      reconciledBy: RECONCILER_LABEL,
    },
    summary as InboxSummary
  );

  const moved = await transitionInboxCommand(tx, {
    orgId,
    commandId: command.id,
    from: "Processing",
    // Succeeded, because the effect DID commit — the ambiguity a remote crash
    // creates does not exist here. What the observation decides is the
    // resultCode (`ok` vs `ok_unverified`) and the ITEM's state.
    to: "Succeeded",
    resultCode: settlement.resultCode,
    resultJson: json,
    effectRef: command.effectRef,
    completedAt: now,
    reconciledAt: now,
  });
  if (!moved.ok) return { skipped: 1 };

  const settled = await settleInboxItem(tx, {
    orgId,
    itemId: command.itemId,
    state: settlement.itemState,
    executionState: settlement.executionState,
    outcomeCode: settlement.outcomeCode,
    outcomeRef: settlement.outcomeRef,
    observedAt: now,
    observedState: observation.observedState,
    outcomeVerifiedAt: settlement.outcomeVerifiedAt,
    resolvedAt: settlement.resolvedAt,
    blockedReason: null,
    driftReason: settlement.driftReason,
    expectExecutionState: "Effected",
  });
  reportUnsettled(settled, { orgId, commandId: command.id, itemId: command.itemId });

  await logActionCritical(
    systemActor(orgId, RECONCILER_LABEL),
    {
      action: "inbox.command_reconciled",
      entityType: "InboxCommand",
      entityId: command.id,
      changes: {
        after: {
          status: "Succeeded",
          resultCode: settlement.resultCode,
          outcomeVerified: settlement.outcomeVerified,
          itemState: settlement.itemState,
          lane: "local",
        },
      },
    },
    tx
  );

  return { observedAndSettled: 1 };
}

/**
 * The state the item was claimed FROM, read off the command row where the claim
 * recorded it (`InboxCommand.claimedFromState`).
 *
 * A crashed local action left the item `Processing`, so this is no longer
 * derivable from the item — and an unconfirmed observation must restore the item
 * to where it CAME from. Restoring a hardcoded `Open` would silently de-escalate
 * an aged `Escalated` card, which is invisible because both states are
 * individually valid.
 *
 * `Open` remains the fallback for a row written before the column existed, and
 * for a stored value outside the vocabulary: it is the state that makes the card
 * visible and decidable again, and it never hides work. `Processing` is refused
 * outright — restoring it would strand the item exactly as the settlement law
 * describes.
 */
function claimedFrom(command: InboxCommandRow): InboxItemState {
  const stored = command.claimedFromState;
  if (stored === null || stored === "Processing") return "Open";
  return (ITEM_STATES as readonly string[]).includes(stored) ? (stored as InboxItemState) : "Open";
}

/**
 * Settle a committed-but-UNOBSERVABLE local effect: the receipt is terminal
 * (`Succeeded` — the effect did commit, that is not in doubt) with
 * `ok_unverified`, and the item goes back to where it was claimed from, flagged
 * `Unverified` with the reason on the row. Loud, visible, and never a resolution
 * nothing corroborated.
 */
async function settleUnobservable(
  tx: Prisma.TransactionClient,
  orgId: string,
  command: InboxCommandRow,
  item: InboxItemRow,
  now: Date,
  reason: string
): Promise<Partial<InboxReconcileSummary>> {
  const { json } = buildInboxResultJson(
    {
      actionKey: command.actionKey,
      itemId: command.itemId,
      resultCode: "ok_unverified",
      effectRef: command.effectRef,
      outcomeVerified: false,
      reason,
      reconciledBy: RECONCILER_LABEL,
    },
    null
  );
  const moved = await transitionInboxCommand(tx, {
    orgId,
    commandId: command.id,
    from: "Processing",
    to: "Succeeded",
    resultCode: "ok_unverified",
    resultJson: json,
    effectRef: command.effectRef,
    completedAt: now,
    reconciledAt: now,
  });
  if (!moved.ok) return { skipped: 1 };

  const settled = await settleInboxItem(tx, {
    orgId,
    itemId: command.itemId,
    state: claimedFrom(command),
    executionState: "Unverified",
    outcomeCode: "effect_unobservable",
    outcomeRef: command.effectRef,
    observedAt: null,
    observedState: null,
    outcomeVerifiedAt: null,
    resolvedAt: null,
    blockedReason: null,
    driftReason: reason,
    expectExecutionState: "Effected",
  });
  reportUnsettled(settled, { orgId, commandId: command.id, itemId: item.id });

  await logActionCritical(
    systemActor(orgId, RECONCILER_LABEL),
    {
      action: "inbox.command_reconciled",
      entityType: "InboxCommand",
      entityId: command.id,
      changes: {
        after: { status: "Succeeded", resultCode: "ok_unverified", reason, lane: "local" },
      },
    },
    tx
  );
  return { observedAndSettled: 1 };
}

// ---------------------------------------------------------------------------
// Rules 2 + 3 — REMOTE
// ---------------------------------------------------------------------------

async function reconcileRemote(
  tx: Prisma.TransactionClient,
  orgId: string,
  command: InboxCommandRow,
  now: Date
): Promise<Partial<InboxReconcileSummary>> {
  const first = await applyRemoteTransition(tx, orgId, command, now);
  if (first !== null) return first;

  // TWO ATTEMPTS AT MOST. The `never_dispatched` classification is a claim about
  // `dispatchedAt`, so its CAS pins `dispatchedAt: null`; a count of 0 there
  // does NOT mean "someone else finished it" — the commonest cause is the
  // decider stamping its dispatch in exactly that window — so the row is
  // RE-READ and RE-CLASSIFIED. Re-reading is what turns a wrong terminal
  // `never_dispatched` (item wrongly released, effect possibly sent) into the
  // correct `Unknown`.
  const fresh = await findInboxCommandById(tx, orgId, command.id);
  if (!fresh || fresh.status !== "Processing") return { skipped: 1 };
  const second = await applyRemoteTransition(tx, orgId, fresh, now);
  return second ?? { skipped: 1 };
}

async function applyRemoteTransition(
  tx: Prisma.TransactionClient,
  orgId: string,
  command: InboxCommandRow,
  now: Date
): Promise<Partial<InboxReconcileSummary> | null> {
  const neverDispatched = command.dispatchedAt === null;
  const resultCode = neverDispatched ? "never_dispatched" : "outcome_unknown";
  const reason = neverDispatched
    ? "the deciding process died before the effect was dispatched; no effect was attempted"
    : "the deciding process died after dispatch; the outcome is not known and must not be retried blindly";

  const { json } = buildInboxResultJson(
    {
      actionKey: command.actionKey,
      itemId: command.itemId,
      resultCode,
      reason,
      reconciledBy: RECONCILER_LABEL,
    },
    null
  );

  const moved = await transitionInboxCommand(tx, {
    orgId,
    commandId: command.id,
    from: "Processing",
    to: neverDispatched ? "Rejected" : "Unknown",
    resultCode,
    resultJson: json,
    completedAt: now,
    // The classification's own premise, pinned into the predicate.
    expectDispatchedAtNull: neverDispatched,
  });
  if (!moved.ok) return null;

  const settled = neverDispatched
    ? await settleInboxItem(tx, {
        orgId,
        itemId: command.itemId,
        state: "Open",
        executionState: "NotStarted",
        outcomeCode: null,
        outcomeRef: null,
        observedAt: null,
        observedState: null,
        outcomeVerifiedAt: null,
        resolvedAt: null,
        blockedReason: null,
        clearSendLease: true,
      })
    : await settleInboxItem(tx, {
        orgId,
        itemId: command.itemId,
        state: "Blocked",
        executionState: "Unverified",
        outcomeCode: "unknown",
        outcomeRef: null,
        observedAt: null,
        observedState: null,
        outcomeVerifiedAt: null,
        resolvedAt: null,
        blockedReason: reason,
        clearSendLease: true,
      });
  reportUnsettled(settled, { orgId, commandId: command.id, itemId: command.itemId });

  await logActionCritical(
    systemActor(orgId, RECONCILER_LABEL),
    {
      action: "inbox.command_reconciled",
      entityType: "InboxCommand",
      entityId: command.id,
      changes: {
        after: { status: neverDispatched ? "Rejected" : "Unknown", resultCode, reason, lane: "remote" },
      },
    },
    tx
  );

  return neverDispatched ? { terminatedNeverDispatched: 1 } : { movedToUnknown: 1 };
}

// ---------------------------------------------------------------------------
// The tick hook
// ---------------------------------------------------------------------------

export interface InboxReconcileTickResult {
  readonly orgs: number;
  readonly orgErrors: number;
  readonly totals: InboxReconcileSummary;
}

/**
 * THE TICK HOOK: one bounded pass over the supplied orgs, per-org isolated.
 *
 * Per-org isolation is the cron convention in this repo for a reason — one
 * tenant's throw must not abort the fan-out, and the failed org is REPORTED
 * rather than silently dropped.
 *
 * ⚠️ BOUNDED, NOT FAIR. This walks the orgs it is given, in order, with no
 * durable cursor and no deadline budget — the shape D-2026-0719-9 warns about
 * (always starting at the same tenant starves the tail). That is acceptable at
 * today's org count and at a sweep that costs one empty read per org; it is NOT
 * acceptable once the queue is armed for many tenants. Adopting
 * `needs-attention/reconcile-sweep.ts`'s keyset cursor + execution budget is the
 * stated prerequisite for arming the inbox buttons for more than the pilot org.
 */
export async function runInboxReconcileTick(
  orgIds: readonly string[],
  now: Date,
  options: InboxReconcileOptions = {}
): Promise<InboxReconcileTickResult> {
  let totals = EMPTY;
  let orgErrors = 0;
  for (const orgId of orgIds) {
    try {
      totals = merge(totals, await reconcileInboxCommands(orgId, now, options));
    } catch (e) {
      orgErrors += 1;
      captureError(e, { scope: "inbox.reconcile.org", extra: { orgId } });
    }
  }
  return { orgs: orgIds.length, orgErrors, totals };
}

// ---------------------------------------------------------------------------
// Per-row isolation + honest counts
// ---------------------------------------------------------------------------

async function isolateRow(
  commandId: string,
  fn: () => Promise<Partial<InboxReconcileSummary>>
): Promise<Partial<InboxReconcileSummary>> {
  try {
    return await fn();
  } catch (e) {
    captureError(e, { scope: "inbox.reconcile.row", extra: { commandId } });
    return { skipped: 1 };
  }
}

/** A projection write that moved no row means the command and the queue now
 *  disagree. Not recoverable from here — but never silent. */
function reportUnsettled(
  affected: number,
  context: { orgId: string; commandId: string; itemId: string }
): void {
  if (affected === 1) return;
  captureError(new Error("inbox item did not settle with its reconciled command"), {
    scope: "inbox.reconcile.item_not_settled",
    extra: { ...context, affected },
  });
}

function merge(
  base: InboxReconcileSummary,
  delta: Partial<InboxReconcileSummary>
): InboxReconcileSummary {
  return {
    observedAndSettled: base.observedAndSettled + (delta.observedAndSettled ?? 0),
    terminatedNeverDispatched:
      base.terminatedNeverDispatched + (delta.terminatedNeverDispatched ?? 0),
    movedToUnknown: base.movedToUnknown + (delta.movedToUnknown ?? 0),
    leaseHeld: base.leaseHeld + (delta.leaseHeld ?? 0),
    skipped: base.skipped + (delta.skipped ?? 0),
  };
}
