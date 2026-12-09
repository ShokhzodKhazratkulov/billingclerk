/**
 * The offline command lifecycle — claim, complete, defer, recover, reset.
 *
 * Split out of repository.ts at the 600-LOC ratchet. Every function here runs
 * inside `mutateStore`, so a claim and the status write it depends on are
 * serialized against every other mutation, including the condition-mark edits
 * that touch the same commands.
 */
import { currentActorScope } from '@/lib/actor-scope';
import { shouldResumeBlockedRow } from './auth-resume';
import {
  ensureCommand,
  mutateStore,
  normalizeSession,
  updateCommandItem,
} from './store';
import type {
  DurableInspectionSession,
  OfflineCommand,
} from './store';
import { pruneOrphanCommands, settleRemovedMarks } from './condition-repository';
import { confirmIsSuperseded } from './confirm-supersede';
import {
  workflowStateOrdinal,
  type DriverWorkflowState,
} from '@billingclerk/shared/mobile/workflow-contract';
import { invalidStateDirection } from './sync-contract';

export async function resumeAuthenticationCommands(
  authenticationKey: string
): Promise<number> {
  return mutateStore((store) => {
    // The actor this document belongs to. `mutateStore` already refused to open
    // it without one, so this is never null in practice — it is read here so the
    // per-row gate compares against the SAME identity the key was built from.
    const userId = currentActorScope()?.userId ?? null;
    let resumed = 0;
    for (const command of Object.values(store.commands)) {
      if (!shouldResumeBlockedRow(command, authenticationKey, userId)) {
        continue;
      }
      command.status = 'queued';
      command.nextAttemptAt = null;
      command.errorCode = null;
      command.error = null;
      command.blockedAuthenticationKey = null;
      command.blockedUserId = null;
      command.updatedAt = new Date().toISOString();
      const session = store.sessions[command.sessionKey];
      if (session) updateCommandItem(session, command);
      resumed += 1;
    }
    return resumed;
  });
}

/**
 * One-shot recovery for the installed base.
 *
 * Every workflow refusal that shipped before this build landed as `blocked`,
 * and `blocked` is terminal for the life of the install: `claimCommand` refuses
 * it, `ensureCommand` returns the dead command rather than minting a fresh one,
 * and the only revival path in the app is `resumeAuthenticationCommands`. So a
 * dispatcher who tapped Start in the TMS while the driver was out of signal
 * permanently killed that driver's queued advance. This re-queues those.
 *
 * Scoped to `confirm-workflow` deliberately. An `upload-evidence` 409 is a
 * photo-cap breach and an `upload-damage` 409 is a signed-phase conflict — both
 * genuinely terminal — and `settleRemovedMarks` reads `status === 'blocked'` on
 * `upload-damage` to decide whether a tombstone may be retired, so widening the
 * kind filter would quietly change that decision too.
 *
 * `refusalResumedAt` is what makes this exactly-once per command and durable.
 * A process-lifetime flag would not be: sync re-runs on mount, on every
 * foreground, on every network flip and on every retry tick, so a command whose
 * refusal really is permanent would be re-queued, refused, and re-queued
 * forever — an unbounded request loop the driver cannot see.
 */
export async function resumeRefusedWorkflowCommands(): Promise<number> {
  return mutateStore((store) => {
    let resumed = 0;
    for (const command of Object.values(store.commands)) {
      if (
        command.status !== 'blocked' ||
        command.kind !== 'confirm-workflow' ||
        command.refusalResumedAt !== null ||
        (command.errorCode !== 'http_409' && command.errorCode !== 'http_422')
      ) {
        continue;
      }
      const now = new Date().toISOString();
      command.status = 'queued';
      // Null, not a backoff: a future nextAttemptAt fails `isDue` and the
      // command would sit unselected until something else armed the timer.
      command.nextAttemptAt = null;
      command.errorCode = null;
      command.error = null;
      command.reason = null;
      command.detail = null;
      command.refusalResumedAt = now;
      command.updatedAt = now;
      const session = store.sessions[command.sessionKey];
      if (session) updateCommandItem(session, command);
      resumed += 1;
    }
    return resumed;
  });
}

/**
 * Retire every queued `confirm-workflow` on this load that the load has already
 * overtaken.
 *
 * On a multi-vehicle load each vehicle's session queues its own confirm. They
 * wait together on the evidence gate, ONE of them wins and advances the stop,
 * and every sibling's retry then meets `invalid_state` — excluded from the
 * clearing set on purpose, because from ahead of the target no retry can ever
 * succeed. Left alone the sibling goes orange, then red, then terminal, on a
 * load that is completely healthy. That is the false alarm that teaches drivers
 * the refusal banner is noise, which matters most because A9 routes the command
 * recording their PAY through the same banner.
 *
 * The observed state is INJECTED. This layer holds sessions and commands and
 * never loads, so the caller reads `load.workflow.state` and passes it in.
 *
 * Retires through the ORDINARY terminal path — status `done` plus a
 * `supersededAt` marker — rather than a new status member. `OfflineCommandStatus`
 * is persisted, and an older build reading a store that contains an unknown
 * status falls through the exhaustive switch in `updateCommandItem`. `done` is
 * the honest word: the transition this command existed to cause did happen. The
 * marker is what records that the server never saw THIS request.
 *
 * `done` commands are skipped, so this is naturally idempotent — a re-run after
 * the next sync retires nothing a second time.
 */
/**
 * Release a confirm that was refused from BEHIND its requirement, now that the
 * requirement has landed.
 *
 * The measured wedge: a stop signed and closed out while the load was still
 * `PickupArrived` sent `confirm-pickup-inspection`, whose from-state is
 * `VinVerified`. The server refused 409 `invalid_state`, the old classifier
 * treated every `invalid_state` as terminal, and the command went `blocked` at
 * attempt ONE. The stop could never close and the chain never fired.
 *
 * `classifySyncFailure` now keeps that case revivable (`invalidStateDirection`),
 * so a NEW wedge heals itself on the armed retry. This exists for the two cases
 * that cannot: an install already carrying a `blocked` row from before that fix,
 * and one that spent its whole refusal ceiling while the VIN was still owed.
 *
 * NARROW, and every clause is load-bearing:
 *
 * - `confirm-workflow` only. Nothing else is refused this way.
 * - reason `invalid_state` only, and only from BEHIND. From ahead the refusal is
 *   genuinely terminal, and reviving it would put a command on the radio that
 *   can never be accepted.
 * - the load must now BE at or past what the command needed. That is what makes
 *   this self-limiting rather than a loop: it fires only after the prerequisite
 *   actually landed, and once the command is re-sent it either succeeds or is
 *   re-classified — this function never sees it again in the same state.
 * - `attempts` is untouched, so the replay goes out under the SAME requestId and
 *   the server's ledger still recognises it.
 *
 * The observed state is INJECTED, like `retireSupersededConfirms` beside it:
 * this layer holds sessions and commands and never loads.
 */
export async function releaseConfirmsAwaitingPrerequisite(
  loadId: string,
  observedState: DriverWorkflowState | undefined
): Promise<number> {
  if (!observedState) return 0;
  const observedOrdinal = workflowStateOrdinal(observedState);
  if (observedOrdinal < 0) return 0;
  return mutateStore((store) => {
    let released = 0;
    for (const command of Object.values(store.commands)) {
      if (command.kind !== 'confirm-workflow') continue;
      if (command.reason !== 'invalid_state') continue;
      if (command.status !== 'blocked' && command.status !== 'needs_attention') {
        continue;
      }
      if (command.supersededAt !== null) continue;
      const session = store.sessions[command.sessionKey];
      if (!session || session.loadId !== loadId) continue;
      if (invalidStateDirection(command.detail) !== 'behind') continue;
      // The requirement the refusal named, now measured against where the load
      // actually is. Reading it back off the stored refusal rather than
      // re-deriving it from the command keeps this honest about WHICH step was
      // owed — the server said so at the time.
      const required = (command.detail as { expectedState?: unknown } | null)
        ?.expectedState;
      if (typeof required !== 'string') continue;
      if (observedOrdinal < workflowStateOrdinal(required as DriverWorkflowState)) {
        continue;
      }
      const now = new Date().toISOString();
      command.status = 'queued';
      // Null, not a backoff: a future nextAttemptAt fails `isDue` and the
      // command would sit unselected until something else armed the timer.
      command.nextAttemptAt = null;
      command.errorCode = null;
      command.error = null;
      command.reason = null;
      command.detail = null;
      command.refusalAttempts = 0;
      command.updatedAt = now;
      updateCommandItem(session, command);
      released += 1;
    }
    return released;
  });
}

export async function retireSupersededConfirms(
  loadId: string,
  observedState: DriverWorkflowState | null | undefined
): Promise<number> {
  return mutateStore((store) => {
    let retired = 0;
    for (const command of Object.values(store.commands)) {
      if (command.kind !== 'confirm-workflow' || command.status === 'done') {
        continue;
      }
      const session = store.sessions[command.sessionKey];
      if (!session || session.loadId !== loadId) continue;
      if (!confirmIsSuperseded(session.phase, observedState)) continue;

      const now = new Date().toISOString();
      command.status = 'done';
      command.supersededAt = now;
      // Cleared for the same reason `completeCommand` clears them: nothing here
      // is still pending, and a stale reason string keeps the banner lit.
      command.nextAttemptAt = null;
      command.errorCode = null;
      command.error = null;
      command.reason = null;
      command.detail = null;
      command.blockedAuthenticationKey = null;
      command.blockedUserId = null;
      command.refusalAttempts = 0;
      command.updatedAt = now;
      command.completedAt = now;
      // NOT `session.workflowConfirmedAt`: this session's confirm was never
      // accepted, and stamping it would let the app claim a round trip that
      // never happened. The load advanced; this request did not.
      updateCommandItem(session, command);
      retired += 1;
    }
    return retired;
  });
}

/**
 * Drop the backoff on every refused command so the next drain sends it now.
 *
 * For the DRIVER-INITIATED path only. `needs_attention` carries a future
 * `nextAttemptAt`, and `nextEligibleCommand` skips anything not yet due — so
 * without this, a driver who taps Sync on a refused load watches nothing happen,
 * twice. The automatic paths (mount, foreground, network flip, retry tick) must
 * NOT call this: the backoff is what keeps a refusal that has not cleared off
 * the radio.
 *
 * A `retryable` `sign-inspection` is in scope too, and ONLY that kind.
 * `transport.signInspection` refuses at send time with a plain Error when the
 * vehicle's condition has not been stated, and a plain Error classifies as
 * `retryable` with the ordinary backoff — capped at five minutes. So the driver
 * who fixes the problem, walks back to the phone and taps Sync would watch
 * nothing happen for minutes on a command that is ready to go. `attestNoDamage`
 * and `enqueueConditionMark` already re-arm it, but they cannot catch the case
 * where the refusal lands AFTER the fix (the drain was mid-flight), and Sync is
 * the driver's only other lever.
 *
 * Not widened to every `retryable` command: for the rest, that status means a
 * 429 or a 5xx or a dead radio, and the backoff is protecting a server or a
 * battery. Sign is the one whose refusal the DRIVER can clear.
 *
 * Deliberately does not touch `attempts`, so the attempt ceiling still ends a
 * refusal that is never going to clear no matter how often it is tapped — and
 * so the retry replays under the same requestId the server compares.
 */
export async function clearRefusalBackoff(loadId?: string): Promise<number> {
  return mutateStore((store) => {
    let cleared = 0;
    for (const command of Object.values(store.commands)) {
      const driverClearable =
        command.status === 'needs_attention' ||
        (command.status === 'retryable' && command.kind === 'sign-inspection');
      if (!driverClearable || command.nextAttemptAt === null) {
        continue;
      }
      // Scoped to the load whose button was pressed. Unscoped, a tap on load A
      // re-fires load B's refusal too — spending B's refusal budget on an
      // intention the driver never had, for a load they may not even be near.
      if (loadId !== undefined) {
        const session = store.sessions[command.sessionKey];
        if (!session || session.loadId !== loadId) continue;
      }
      command.nextAttemptAt = null;
      command.updatedAt = new Date().toISOString();
      const session = store.sessions[command.sessionKey];
      if (session) updateCommandItem(session, command);
      cleared += 1;
    }
    return cleared;
  });
}

export async function recoverInterruptedCommands(
  sessionKeyValue?: string
): Promise<number> {
  return mutateStore((store) => {
    let recovered = 0;
    // Retire tombstones whose delete has landed (or whose upload proved the row
    // never existed), then drop commands whose entity is gone. Both run before
    // the interrupted-command sweep so a pass never claims a command that can
    // no longer build a payload.
    settleRemovedMarks(store);
    pruneOrphanCommands(store);
    for (const command of Object.values(store.commands)) {
      if (
        command.status !== 'syncing' ||
        (sessionKeyValue && command.sessionKey !== sessionKeyValue)
      ) {
        continue;
      }
      command.status = 'queued';
      command.updatedAt = new Date().toISOString();
      recovered += 1;
      const session = store.sessions[command.sessionKey];
      if (!session || !command.entityId) continue;
      if (command.kind === 'upload-evidence') {
        session.evidence = session.evidence.map((item) =>
          item.id === command.entityId ? { ...item, status: 'queued' } : item
        );
      }
      if (command.kind === 'upload-damage') {
        session.damages = session.damages.map((item) =>
          item.id === command.entityId ? { ...item, status: 'queued' } : item
        );
      }
    }
    return recovered;
  });
}

export async function claimCommand(
  commandId: string
): Promise<OfflineCommand | null> {
  return mutateStore((store) => {
    const entry = Object.entries(store.commands).find(
      ([, command]) => command.id === commandId
    );
    if (!entry) return null;
    const [identity, command] = entry;
    if (
      command.status === 'done' ||
      command.status === 'blocked' ||
      command.status === 'syncing'
    ) {
      return null;
    }
    const next = {
      ...command,
      status: 'syncing' as const,
      attempts: command.attempts + 1,
      nextAttemptAt: null,
      errorCode: null,
      error: null,
      // Cleared with the rest of the last attempt's failure. `next` is built by
      // spread, so a reason left standing here would outlive the refusal that
      // produced it and be printed beside an unrelated later error.
      reason: null,
      detail: null,
      updatedAt: new Date().toISOString(),
    };
    store.commands[identity] = next;
    const session = store.sessions[next.sessionKey];
    if (session) updateCommandItem(session, next);
    return next;
  });
}

export async function completeCommand(
  commandId: string,
  result: {
    resultId?: string | null;
    token?: string;
    inspectionId?: string;
  } = {}
): Promise<DurableInspectionSession | null> {
  return mutateStore((store) => {
    const entry = Object.entries(store.commands).find(
      ([, command]) => command.id === commandId
    );
    if (!entry) return null;
    const [identity, command] = entry;
    const now = new Date().toISOString();
    const next: OfflineCommand = {
      ...command,
      status: 'done',
      resultId: result.resultId ?? command.resultId,
      nextAttemptAt: null,
      errorCode: null,
      error: null,
      blockedAuthenticationKey: null,
      blockedUserId: null,
      reason: null,
      detail: null,
      // The refusal cleared. The next one starts from a full budget.
      refusalAttempts: 0,
      updatedAt: now,
      completedAt: now,
    };
    store.commands[identity] = next;
    const session = store.sessions[next.sessionKey];
    if (!session) return null;
    if (result.token) session.token = result.token;
    if (result.inspectionId) session.inspectionId = result.inspectionId;
    if (next.kind === 'sign-inspection') {
      session.signedAt = now;
      // Trip movement advancement rides the Trip outbox, not the legacy Load
      // workflow confirm. For a Trip session the signed evidence is therefore
      // the inspection queue's terminal responsibility.
      if (session.tripScope) session.completedAt = now;
    }
    if (next.kind === 'confirm-workflow') {
      session.workflowConfirmedAt = now;
      session.completedAt = now;
    }
    if (next.kind === 'submit-feedback') {
      session.feedback.submittedAt = now;
    }
    session.updatedAt = now;
    updateCommandItem(session, next);
    return normalizeSession(session);
  });
}

export async function deferCommand(
  commandId: string,
  failure: {
    status: 'queued' | 'retryable' | 'needs_attention' | 'blocked';
    errorCode: string;
    error: string;
    nextAttemptAt?: string | null;
    blockedAuthenticationKey?: string | null;
    reason?: string | null;
    detail?: unknown;
    /** Consecutive server refusals INCLUDING this one, or 0 for any failure
     *  that is not a refusal. The caller owns the arithmetic because only it
     *  knows what the classifier decided. */
    refusalAttempts?: number;
  }
): Promise<DurableInspectionSession | null> {
  return mutateStore((store) => {
    const entry = Object.entries(store.commands).find(
      ([, command]) => command.id === commandId
    );
    if (!entry) return null;
    const [identity, command] = entry;
    const next: OfflineCommand = {
      ...command,
      status: failure.status,
      nextAttemptAt: failure.nextAttemptAt ?? null,
      errorCode: failure.errorCode,
      error: failure.error,
      blockedAuthenticationKey:
        failure.errorCode === 'authentication_required'
          ? (failure.blockedAuthenticationKey ?? null)
          : null,
      // Stamped HERE, from the scope this write is already keyed by, rather
      // than plumbed down from the sync pass: the owner of a row can never
      // disagree with the document it is written into.
      blockedUserId:
        failure.errorCode === 'authentication_required'
          ? (currentActorScope()?.userId ?? null)
          : null,
      // Set explicitly, never left to the spread: this failure's reason, or
      // none. Defaulting to the previous attempt's would attach
      // `cod_unresolved` to a plain network timeout.
      reason: failure.reason ?? null,
      detail: failure.detail ?? null,
      refusalAttempts: failure.refusalAttempts ?? 0,
      updatedAt: new Date().toISOString(),
    };
    store.commands[identity] = next;
    const session = store.sessions[next.sessionKey];
    if (!session) return null;
    session.updatedAt = next.updatedAt;
    updateCommandItem(session, next);
    return normalizeSession(session);
  });
}

export async function resetInspectionToken(
  sessionKeyValue: string
): Promise<void> {
  await mutateStore((store) => {
    const session = store.sessions[sessionKeyValue];
    if (!session) return;
    session.token = null;
    session.updatedAt = new Date().toISOString();
    const mint = Object.values(store.commands).find(
      (command) =>
        command.sessionKey === sessionKeyValue && command.kind === 'mint-token'
    );
    if (mint) {
      mint.status = 'queued';
      mint.nextAttemptAt = null;
      mint.errorCode = null;
      mint.error = null;
      mint.reason = null;
      mint.detail = null;
      mint.completedAt = null;
      mint.updatedAt = session.updatedAt;
    } else {
      ensureCommand(store, session, 'mint-token', null);
    }
  });
}
