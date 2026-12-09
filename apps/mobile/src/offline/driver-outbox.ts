/** Durable driver commands; contract decisions live in driver-outbox-contract.
 * mutateDriverOutbox serializes writers so concurrent enqueues cannot lose work.
 */
import { collectionOutcomeError } from '@billingclerk/shared/collection-method';
import { currentActorScope } from '@/lib/actor-scope';
import { shouldResumeBlockedRow } from '@/inspection/auth-resume';
import type { DriverWorkflowCommand } from '@billingclerk/shared/mobile/workflow-contract';
import {
  driverRequestId,
  localIntentId,
  mutateDriverOutbox,
  readDriverOutbox,
  SETTLED_RETENTION_MS,
  subscribeDriverOutbox,
  waitForDriverOutbox,
} from './driver-outbox-store';

import type {
  CodReportIntentPayload,
  DelayReportIntentPayload,
  DriverIntent,
  DriverIntentKind,
  DriverIntentPayload,
  DriverOutbox,
  ExpenseClaimIntentPayload,
  VehicleMissingIntentPayload,
  WorkflowIntentPayload,
} from './driver-outbox-types';
import { intentDedupeKey, type LoadSyncCounts } from './driver-outbox-contract';

// Re-exported so every existing `from './driver-outbox'` import keeps working.
export {
  driverRequestId,
  localIntentId,
  mutateDriverOutbox,
  readDriverOutbox,
  subscribeDriverOutbox,
  waitForDriverOutbox,
};

// Re-exported so every existing `from './driver-outbox'` import keeps working.
// It LIVES in the contract because `chainProtectedDedupeKeys` has to produce
// byte-identical keys, and a format defined in one module and rebuilt in
// another is a drift that would silently protect nothing.
export { intentDedupeKey };

function newIntent(input: {
  loadId: string | null;
  kind: DriverIntentKind;
  entityKey: string | null;
  payload: DriverIntentPayload;
  now: string;
}): DriverIntent {
  const id = localIntentId();
  return {
    id,
    dedupeKey: intentDedupeKey(input.loadId, input.kind, input.entityKey),
    loadId: input.loadId,
    kind: input.kind,
    payload: input.payload,
    requestId: driverRequestId(input.kind, id),
    status: 'queued',
    attempts: 0,
    nextAttemptAt: null,
    errorCode: null,
    error: null,
    reason: null,
    detail: null,
    refusalAttempts: 0,
    blockedAuthenticationKey: null,
    blockedUserId: null,
    supersededAt: null,
    createdAt: input.now,
    updatedAt: input.now,
    completedAt: null,
  };
}

/** Every non-superseded row sharing one dedupe key, newest last. */
function generationsOf(outbox: DriverOutbox, dedupeKey: string): DriverIntent[] {
  return Object.values(outbox.intents)
    .filter((intent) => intent.dedupeKey === dedupeKey && intent.supersededAt === null)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Enqueue an intent unless one already exists for the same subject.
 *
 * THE duplicate-enqueue primitive, and the one the auto-chain leans on. It looks
 * at every generation including settled ones: an `arrive-pickup` that has
 * already reached `done` must not be enqueued a second time by a driver
 * double-tapping a stale screen, and a `start-transit` chained once must not be
 * chained again on the next relaunch.
 */
export function ensureIntent(
  outbox: DriverOutbox,
  input: {
    loadId: string | null;
    kind: DriverIntentKind;
    entityKey: string | null;
    payload: DriverIntentPayload;
  },
  now: string = new Date().toISOString()
): { intent: DriverIntent; created: boolean } {
  const dedupeKey = intentDedupeKey(input.loadId, input.kind, input.entityKey);
  const existing = generationsOf(outbox, dedupeKey);
  const live = existing[existing.length - 1];
  if (live) return { intent: live, created: false };
  const intent = newIntent({ ...input, now });
  outbox.intents[intent.id] = intent;
  return { intent, created: true };
}

/**
 * Bring a failed intent forward because the DRIVER asked.
 *
 * The house rule is that only a driver-initiated action may clear a backoff, and
 * this is one: the driver is looking at the command's own button and pressing
 * it. Without this, pressing it does NOTHING — `ensureIntent` finds the existing
 * intent, declines to create a second, and returns; the command sits out a timer
 * the driver cannot see behind a control that looks live. A button that is drawn
 * and inert is the dead end this whole slice exists to remove, so re-arming is
 * not a convenience, it is the difference between the affordance being real and
 * being a lie.
 *
 * `syncing` is deliberately untouched — a request is on the wire and resetting
 * it would claim otherwise. `attempts` and `refusalAttempts` are untouched too:
 * the requestId is unchanged, so the server still recognises the replay, and the
 * refusal CEILING still bounds what a driver mashing the button can cost.
 */
function rearmIntent(intent: DriverIntent, now: string): void {
  if (
    intent.status !== 'retryable' &&
    intent.status !== 'needs_attention' &&
    intent.status !== 'blocked'
  ) {
    return;
  }
  intent.status = 'queued';
  intent.nextAttemptAt = null;
  intent.errorCode = null;
  intent.error = null;
  intent.reason = null;
  intent.detail = null;
  intent.updatedAt = now;
}

/**
 * Enqueue a workflow command the driver just tapped.
 *
 * The tap path, and the ONLY one that re-arms. `chainLandedConfirmations` calls
 * `ensureIntent` directly for exactly this reason: it runs on every sync pass,
 * so re-arming there would put a blocked `start-transit` back on the radio
 * forever with nobody asking for it.
 */
export async function enqueueWorkflowIntent(input: {
  loadId: string;
  payload: WorkflowIntentPayload;
}): Promise<{ intent: DriverIntent; created: boolean }> {
  return mutateDriverOutbox((outbox) => {
    const result = ensureIntent(outbox, {
      loadId: input.loadId,
      kind: 'workflow',
      // The COMMAND is the subject. Two taps of "Arrived" are one intent; an
      // acknowledge and an arrive on the same load are two.
      entityKey: input.payload.command,
      payload: { kind: 'workflow', value: input.payload },
    });
    // A named server refusal proves the old body was not applied. A new tap
    // after upgrade may mint a new request; retries never rewrite old evidence.
    if (!result.created && result.intent.reason === 'update_required' &&
        ['blocked', 'needs_attention'].includes(result.intent.status) &&
        result.intent.payload.kind === 'workflow' &&
        !result.intent.payload.value.workflowCapability &&
        input.payload.workflowCapability === 'driver-workflow-v2') {
      result.intent.supersededAt = new Date().toISOString();
      return ensureIntent(outbox, { loadId: input.loadId, kind: 'workflow',
        entityKey: input.payload.command, payload: { kind: 'workflow', value: input.payload } });
    }
    if (!result.created) rearmIntent(result.intent, new Date().toISOString());
    return result;
  });
}

/**
 * Enqueue or AMEND a content report.
 *
 * Three cases, and the middle one is a money rule rather than a convenience:
 *
 * - Nothing live → a new intent.
 * - A live intent with `attempts === 0` → its payload is replaced IN PLACE and
 *   the requestId is KEPT. Nothing has been on the wire, so no ledger row can
 *   exist under that key and the driver is still editing one report.
 * - A live intent with `attempts > 0` → it is SUPERSEDED and a new intent minted.
 *   That request may have committed with its response lost, so its payload can
 *   no longer be rewritten under the same key without lying to the server's
 *   collision check. And it must never be sent again either: `CodCollection` is
 *   upsert-shaped on `(orgId, loadId)`, so a late replay of the original would
 *   re-apply the stale amount over the correction the driver just made. Retiring
 *   it is what makes the amendment the last word.
 *
 * The same rule covers a `blocked` intent, which is how a driver corrects a VIN
 * or an amount the server refused outright.
 */
export function amendIntent(
  outbox: DriverOutbox,
  input: {
    loadId: string | null;
    kind: DriverIntentKind;
    entityKey: string | null;
    payload: DriverIntentPayload;
  },
  now: string = new Date().toISOString()
): DriverIntent {
  const dedupeKey = intentDedupeKey(input.loadId, input.kind, input.entityKey);
  const generations = generationsOf(outbox, dedupeKey);
  const live = generations.find((intent) => intent.status !== 'done');
  if (live && live.attempts === 0) {
    live.payload = input.payload;
    live.status = 'queued';
    live.nextAttemptAt = null;
    live.errorCode = null;
    live.error = null;
    live.reason = null;
    live.detail = null;
    live.updatedAt = now;
    return live;
  }
  if (live) {
    live.supersededAt = now;
    live.updatedAt = now;
  }
  const intent = newIntent({ ...input, now });
  outbox.intents[intent.id] = intent;
  return intent;
}

/**
 * The money boundary, at the point money becomes DURABLE (C-5).
 *
 * It lives here rather than in the screens' `queue*` helpers for a reason the
 * house has learned twice: `apps/mobile` runs vitest in `node` with no renderer,
 * so a rule inside a hook is a rule nothing can assert. This module is plain
 * async functions, so the rule is tested directly.
 *
 * It THROWS. Not `|| 0`, not a clamp, not a silent skip — every one of those
 * writes a number nobody typed into a store whose whole contract is that what it
 * holds has already been validated. `0` in particular is a legal COD amount
 * ("collected nothing" is a real, reportable outcome), so coercing to it would
 * durably record the driver attesting to something they never said.
 *
 * A second check, deliberately: `parseAppliedCents` and `parseExpenseAmountCents`
 * already gate the buttons. This is the last place the value can be rejected
 * before it outlives the screen that produced it.
 */
function assertDurableMoney(payload: DriverIntentPayload): void {
  if (payload.kind === 'cod-report') {
    const { amountCents } = payload.value;
    if (!Number.isInteger(amountCents) || amountCents < 0) {
      throw new Error('Collection amount must be a whole number of cents.');
    }
  }
  if (payload.kind === 'cod-report' && payload.value.collectionStage) {
    if (payload.value.expectedDueCents == null) throw new Error('Confirm the collection amount before reporting.');
    const error = collectionOutcomeError(payload.value.outcome, payload.value.amountCents, payload.value.expectedDueCents);
    if (error) throw new Error(error);
    if (payload.value.amountCents > 0 && !payload.value.paymentInstrument) throw new Error('Record the payment instrument received.');
  }
  if (payload.kind === 'expense-claim') {
    const { amountCents } = payload.value;
    if (!Number.isInteger(amountCents) || amountCents <= 0) {
      throw new Error('Expense amount must be a whole number of cents above zero.');
    }
  }
}

export async function enqueueContentIntent(input: {
  loadId: string | null;
  kind: Exclude<DriverIntentKind, 'workflow'>;
  entityKey: string | null;
  payload:
    | { kind: 'cod-report'; value: CodReportIntentPayload }
    | { kind: 'expense-claim'; value: ExpenseClaimIntentPayload }
    | { kind: 'vehicle-missing'; value: VehicleMissingIntentPayload }
    | { kind: 'delay-report'; value: DelayReportIntentPayload };
}): Promise<DriverIntent> {
  // BEFORE the store is opened, so a rejected value never reaches the write
  // queue at all.
  assertDurableMoney(input.payload);
  return mutateDriverOutbox((outbox) => amendIntent(outbox, input));
}

export async function listDriverIntents(): Promise<DriverIntent[]> {
  const outbox = await readDriverOutbox();
  return Object.values(outbox.intents);
}

/** Every live intent for one load. The merged-view input. */
export async function loadDriverIntents(loadId: string): Promise<DriverIntent[]> {
  const outbox = await readDriverOutbox();
  return Object.values(outbox.intents).filter((intent) => intent.loadId === loadId);
}

/**
 * Return a `syncing` intent to `queued` after a process death.
 *
 * `attempts` is deliberately NOT rewound. It was incremented before the request
 * went out, so the request may have reached the server; the count is what tells
 * `amendIntent` that this row's payload can no longer be edited in place.
 */
export async function recoverInterruptedIntents(): Promise<number> {
  return mutateDriverOutbox((outbox) => {
    let recovered = 0;
    for (const intent of Object.values(outbox.intents)) {
      if (intent.status !== 'syncing') continue;
      intent.status = 'queued';
      intent.updatedAt = new Date().toISOString();
      recovered += 1;
    }
    return recovered;
  });
}

/**
 * Collect settled rows — but NEVER one something can still re-create.
 *
 * Pruning used to ride inside `recoverInterruptedIntents`, on age alone, and it
 * broke the chain's idempotence in a way that only shows up a month later. The
 * chain is idempotent because `ensureIntent` finds the `done` tombstone of a
 * command it already enqueued; the inspection store, meanwhile, NEVER prunes a
 * landed `confirm-workflow`. So the moment age collected that tombstone, the
 * still-present confirm re-created the command with a NEW id and a NEW
 * requestId — a fresh command the server had never seen, for a stop closed out
 * a month ago.
 *
 * Concretely, on a load cancelled after its pickup confirm landed: a fresh
 * `start-transit` every thirty days, refused `invalid_state` with
 * `actualState: 'Cancelled'`, promoted to `needs_attention`, twenty-four
 * backoff retries on the driver's data plan, then blocked residue — repeating
 * once per prune cycle, forever.
 *
 * `protectedDedupeKeys` is what makes re-minting IMPOSSIBLE rather than
 * unlikely: the caller passes exactly the keys the surviving landed confirms
 * could rebuild, so a tombstone outlives its own re-mint source by construction.
 * Both halves of the fix are needed — `chainedWorkflowCommand` also refuses a
 * load that has left the payload — because either alone leaves a hole: the veto
 * cannot see a load it has no record of, and protection alone would keep the
 * tombstone but still let a re-listed load chain a command it had finished.
 */
export async function pruneSettledIntents(
  protectedDedupeKeys: ReadonlySet<string>,
  now: number = Date.now()
): Promise<number> {
  return mutateDriverOutbox((outbox) => {
    let pruned = 0;
    const cutoff = now - SETTLED_RETENTION_MS;
    for (const [key, intent] of Object.entries(outbox.intents)) {
      const settledAt = intent.completedAt ?? intent.supersededAt;
      if (!settledAt) continue;
      if (new Date(settledAt).getTime() >= cutoff) continue;
      if (protectedDedupeKeys.has(intent.dedupeKey)) continue;
      delete outbox.intents[key];
      pruned += 1;
    }
    return pruned;
  });
}

export async function claimIntent(intentId: string): Promise<DriverIntent | null> {
  return mutateDriverOutbox((outbox) => {
    const intent = outbox.intents[intentId];
    if (!intent) return null;
    if (
      intent.status === 'done' ||
      intent.status === 'blocked' ||
      intent.status === 'syncing' ||
      intent.supersededAt !== null
    ) {
      return null;
    }
    intent.status = 'syncing';
    intent.attempts += 1;
    intent.nextAttemptAt = null;
    intent.errorCode = null;
    intent.error = null;
    // Cleared with the rest of the last attempt's failure, or a reason outlives
    // the refusal that produced it and gets printed beside an unrelated error.
    intent.reason = null;
    intent.detail = null;
    intent.updatedAt = new Date().toISOString();
    return { ...intent };
  });
}

export async function completeIntent(intentId: string): Promise<void> {
  await mutateDriverOutbox((outbox) => {
    const intent = outbox.intents[intentId];
    if (!intent) return;
    const now = new Date().toISOString();
    intent.status = 'done';
    intent.errorCode = null;
    intent.error = null;
    intent.reason = null;
    intent.detail = null;
    intent.refusalAttempts = 0;
    intent.completedAt = now;
    intent.updatedAt = now;
  });
}

export async function deferIntent(
  intentId: string,
  patch: {
    status: DriverIntent['status'];
    errorCode: string | null;
    error: string | null;
    nextAttemptAt?: string | null;
    blockedAuthenticationKey?: string | null;
    reason?: string | null;
    detail?: unknown;
    refusalAttempts?: number;
  }
): Promise<void> {
  await mutateDriverOutbox((outbox) => {
    const intent = outbox.intents[intentId];
    if (!intent) return;
    intent.status = patch.status;
    intent.errorCode = patch.errorCode;
    intent.error = patch.error;
    intent.nextAttemptAt = patch.nextAttemptAt ?? null;
    intent.blockedAuthenticationKey = patch.blockedAuthenticationKey ?? null;
    // Stamped from the scope this document is already keyed by (see
    // `command-repository.deferCommand` for the same argument).
    intent.blockedUserId = patch.blockedAuthenticationKey
      ? (currentActorScope()?.userId ?? null)
      : null;
    intent.reason = patch.reason ?? null;
    intent.detail = patch.detail ?? null;
    intent.refusalAttempts = patch.refusalAttempts ?? intent.refusalAttempts;
    intent.updatedAt = new Date().toISOString();
  });
}

/**
 * Bring one load's refused intents forward, for the driver who pressed Sync.
 *
 * Same rule the inspection queue follows: ONLY a driver-initiated retry may
 * clear a backoff, and it is scoped to the load whose button was pressed so a
 * tap on load A cannot spend load B's refusal budget.
 */
export async function clearDriverRefusalBackoff(loadId?: string): Promise<number> {
  return mutateDriverOutbox((outbox) => {
    let cleared = 0;
    for (const intent of Object.values(outbox.intents)) {
      if (intent.supersededAt !== null) continue;
      if (intent.status !== 'needs_attention') continue;
      if (intent.nextAttemptAt === null) continue;
      if (loadId !== undefined && intent.loadId !== loadId) continue;
      intent.nextAttemptAt = null;
      intent.updatedAt = new Date().toISOString();
      cleared += 1;
    }
    return cleared;
  });
}

/**
 * Un-block intents a PREVIOUS session's 401 parked here.
 *
 * THE DEFECT THIS EXISTS FOR (F3). `driver-outbox-sync.ts` writes
 * `status: 'blocked'` with `nextAttemptAt: null` on an `authentication_required`
 * failure and stamps the key that took it — and until now nothing in this queue
 * ever read that stamp back. `nextEligibleIntent` selects only `queued`,
 * `retryable` and `needs_attention`, `claimIntent` refuses a blocked row, and
 * `clearDriverRefusalBackoff` filters on `needs_attention`. So ONE expired
 * cookie permanently killed a queued COD attestation or expense claim: the
 * driver signs in again, everything looks healthy, and that money never reports.
 * The inspection store had the recovery (`resumeAuthenticationCommands`); its
 * two siblings did not. This is the driver-queue half of the pair.
 */
export async function resumeAuthenticationIntents(
  authenticationKey: string
): Promise<number> {
  return mutateDriverOutbox((outbox) => {
    const userId = currentActorScope()?.userId ?? null;
    let resumed = 0;
    for (const intent of Object.values(outbox.intents)) {
      if (intent.supersededAt !== null) continue;
      if (!shouldResumeBlockedRow(intent, authenticationKey, userId)) continue;
      intent.status = 'queued';
      intent.nextAttemptAt = null;
      intent.errorCode = null;
      intent.error = null;
      intent.blockedAuthenticationKey = null;
      intent.blockedUserId = null;
      intent.updatedAt = new Date().toISOString();
      resumed += 1;
    }
    return resumed;
  });
}

/**
 * The wake-up time this queue contributes to the app's self-retry timer.
 *
 * `needs_attention` MUST be in the filter for the same reason it must be in the
 * inspection queue's: a refusal carries a FUTURE `nextAttemptAt` by design, so
 * filtering on `retryable` alone writes a backoff and never reads it, and the
 * queue goes inert between app foregroundings while every unit test stays green.
 */
export async function nextDriverRetryAt(): Promise<string | null> {
  const outbox = await readDriverOutbox();
  return (
    Object.values(outbox.intents)
      .filter(
        (intent) =>
          intent.supersededAt === null &&
          (intent.status === 'retryable' || intent.status === 'needs_attention') &&
          intent.nextAttemptAt !== null
      )
      .map((intent) => intent.nextAttemptAt as string)
      .sort()[0] ?? null
  );
}

/** Per-load counters in the SAME vocabulary the inspection queue reports. */
export async function driverOutboxLoadSummaries(): Promise<
  Record<string, LoadSyncCounts>
> {
  const outbox = await readDriverOutbox();
  const summaries: Record<string, LoadSyncCounts> = {};
  for (const intent of Object.values(outbox.intents)) {
    if (intent.supersededAt !== null || intent.status === 'done') continue;
    if (intent.loadId === null) continue;
    const summary = summaries[intent.loadId] ?? {
      pending: 0,
      blocked: 0,
      syncing: 0,
      needsAttention: 0,
      awaitingCloseout: 0,
      reason: null,
      reasonDetail: null,
      reasonError: null,
      reasonStatus: null,
    };
    summary.pending += 1;
    if (intent.status === 'blocked') summary.blocked += 1;
    if (intent.status === 'syncing') summary.syncing += 1;
    if (intent.status === 'needs_attention') summary.needsAttention += 1;
    // BLOCKED CARRIES ITS REASON TOO. Only `needs_attention` used to, so every
    // surface drew a blocked command as the bare words "Needs attention" beside
    // "1 sync command cannot be sent" — both true, neither saying what happened,
    // and `refusalHeadline` had nothing to resolve. The reason was on the row
    // the whole time.
    //
    // BLOCKED OUTRANKS NEEDS-ATTENTION, and the rank is not cosmetic: every
    // consumer branches on `counts.blocked` first, so first-refusal-wins across
    // both statuses let a load holding a blocked `assignment_changed` and a
    // needs-attention `cod_unresolved` print the blocked branch's line with the
    // COD headline (D-2026-0909-8). `reasonStatus` records which row won so the
    // consumer can refuse a reason that does not belong to its branch. All four
    // fields move TOGETHER, or a detail from one intent prints beside a reason
    // from another and describes a refusal nobody sent.
    if (intent.status === 'needs_attention' || intent.status === 'blocked') {
      const outranks =
        summary.reasonStatus === null ||
        (summary.reasonStatus !== 'blocked' && intent.status === 'blocked');
      if (outranks) {
        summary.reason = intent.reason;
        summary.reasonDetail = intent.detail;
        summary.reasonError = intent.error;
        summary.reasonStatus = intent.status;
      }
    }
    summaries[intent.loadId] = summary;
  }
  return summaries;
}

/**
 * PURGE the whole outbox — DEMO cold start only, never a general utility.
 *
 * `app-provider.tsx`'s `demoLoadOverrides` starts empty on every mount, but
 * this store is SQLite and outlives the process. Without this, a `done`
 * tombstone written by a PRIOR demo session survives the reset that undoes
 * the state it recorded, so `ensureIntent` above finds it and silently
 * no-ops the identical tap forever — a durable dedupe marker outliving the
 * state it guards (C-48). `isDemo` gates it the same way
 * `driverEarningsFixtureFor` gates its fixture: this must be UNREACHABLE for
 * a real session no matter what a caller passes — see `driver-outbox.test.ts`.
 */
export async function purgeDemoDriverOutbox(isDemo: boolean): Promise<number> {
  if (!isDemo) return 0;
  return mutateDriverOutbox((outbox) => {
    const purged = Object.keys(outbox.intents).length;
    outbox.intents = {};
    return purged;
  });
}

export type { DriverIntent, DriverWorkflowCommand };
