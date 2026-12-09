import {
  DRIVER_WORKFLOW_STATES,
  workflowStateOrdinal,
  type DriverWorkflowState,
} from '@billingclerk/shared/mobile/workflow-contract';
import { ApiRequestError } from '@/lib/api-error';
import { isTransportFailure } from '@/offline/transport-failures';
import type {
  DurableInspectionSession,
  OfflineCommand,
  OfflineCommandKind,
} from './repository';

export interface SyncFailureDecision {
  status: 'retryable' | 'needs_attention' | 'blocked';
  errorCode: string;
  nextAttemptAt: string | null;
  stopRun: boolean;
  /** The server's machine-readable refusal discriminant, or null. The one
   *  client-side value is `client_error` — see `CLIENT_ERROR_CEILING`. */
  reason: string | null;
  /** The structured refusal payload (missingAngles, actualState, …). */
  detail: unknown;
}

/**
 * Refusals that CLEAR on their own or through an action someone can still take.
 *
 * Gated on the REASON, never on the status, and that is the whole design. A 409
 * from this API is not one thing: it carries `inspection_missing`, which clears
 * when the owed vehicle is WAIVED by dispatch, and it also carries
 * `idempotency_collision` — where the outbox replays one durable `requestId`,
 * so it collides identically forever.
 *
 * Be precise about that first case, because the obvious version of it is wrong:
 * `inspection_missing` does NOT reliably clear when the sibling vehicle is
 * merely SIGNED. That sibling's own session queues its own `confirm-workflow`,
 * which advances the load — and this command's retry then meets `invalid_state`,
 * which is excluded here, so it terminates. The waiver path is the one that
 * genuinely heals. Retiring a superseded sibling confirm on an observed advance
 * is the real cure and is tracked separately.
 *
 * 422 carries `insufficient_evidence`,
 * which the queued photos behind it are about to supply, and `vin_mismatch`,
 * which no retry has ever fixed. `sync.ts` throws four LOCAL synthetic 422s
 * describing a photo file that is gone from this device.
 *
 * Promote by status and every one of those permanent failures goes onto an
 * unending five-minute curve on the driver's data plan. Promote by name and an
 * unrecognised refusal keeps exactly today's behaviour, which is why widening
 * this set is the only way to change the answer.
 *
 * `load_status_conflict` is deliberately ABSENT: the producers a queued
 * `confirm-workflow` can actually reach mean the stored workflow state is
 * outside the enum, which no retry repairs.
 *
 * `invalid_state` is ABSENT FROM THIS SET, and that is now only half the answer
 * — see `invalidStateDirection` below. The argument recorded here was that
 * refused-then-advanced is the ordinary sequence (the driver taps the button in
 * the foreground, which mints a FRESH requestId, so the ledger cannot absorb the
 * queued replay) and that "from ahead of the target state no retry can ever
 * succeed". Both sentences are true, and both describe ONE DIRECTION.
 *
 * The Simulator matrix found the other one. A stop signed and closed out while
 * the load is still `PickupArrived` sends `confirm-pickup-inspection`, whose
 * from-state is `VinVerified`: the server answers 409 `invalid_state` with
 * `actual: 'PickupArrived'`, which is BEHIND what the command needs, not ahead
 * of it. A retry after `validate-vin` lands would succeed — and this set made it
 * terminal at attempt ONE, so the stop could never close, the chain never fired,
 * and the driver was left with a permanent "needs attention" and no cure.
 *
 * Direction is therefore decided per refusal, from the payload the server
 * already sends, rather than by membership in this set.
 *
 * `cod_unresolved` is listed but unreachable for `confirm-workflow` today — the
 * server produces it only under the `complete` command. It is here so the
 * composite executor inherits the right answer rather than a fresh omission.
 */
export const CLEARING_REFUSAL_REASONS = new Set([
  'inspection_missing',
  'inspection_unsigned',
  'insufficient_evidence',
  'all_vehicles_waived',
  'cod_unresolved',
  // SUPERSEDED, not refused (F2). A released Trip is the execution owner, and
  // the server answers 409 `trip_owned` to every direct command on its loads
  // (`workflow-server.ts`). The refusal widened to trips in `Ready`, so a
  // command a driver queued offline — Arrived, say — meets it the moment
  // dispatch stages that load into a trip. Terminal was the wrong answer twice
  // over: the driver's work is not lost, it is now done through the Trip's own
  // stops, and `blocked` is refused by the claim path for the life of the
  // install (C-72). It also genuinely CLEARS: a trip that is cancelled or
  // leaves the active-work statuses releases the load, and the same command
  // then succeeds. The 24-refusal ceiling still ends it if the trip stays.
  'trip_owned',
]);

/**
 * A refusal that has not cleared in this many CONSECUTIVE REFUSALS is not going
 * to. Without a ceiling, `needs_attention` is just `blocked` with a battery
 * cost.
 *
 * Metered on `refusalAttempts`, never on the command's lifetime `attempts`.
 * `attempts` counts every claim — a radio flap, a 429, a server incident, a
 * driver tapping Sync — and `clearRefusalBackoff` deliberately never resets it.
 * Gate on that and a refusal can arrive already terminal because the budget was
 * spent somewhere else, which restores the exact bug this file removes, only
 * slower and harder to see. `all_vehicles_waived` waits on a dispatcher, which
 * is a timescale where that difference decides the outcome.
 */
export const NEEDS_ATTENTION_REFUSAL_CEILING = 24;

const commandPriority: Record<OfflineCommandKind, number> = {
  'mint-token': 0,
  'upload-evidence': 1,
  'upload-damage': 2,
  'delete-damage': 3,
  'save-fields': 4,
  'sign-inspection': 5,
  'submit-feedback': 6,
  'confirm-workflow': 7,
};

function isDue(command: OfflineCommand, now: Date): boolean {
  return !command.nextAttemptAt || new Date(command.nextAttemptAt) <= now;
}

/**
 * Per-entity dependency ordering for the condition links.
 *
 * A mark carries the SERVER id of its context photo and a close-up carries the
 * SERVER id of its mark. Neither id exists until the other command reaches
 * `done` and projects its resultId onto the session item, so the command is
 * SKIPPED — not stalled — until it does. `.find` over `active` passes over an
 * ineligible command and keeps scanning; a global `return null` here would
 * deadlock every other mark plus the save/sign/confirm tail.
 *
 * Priority ordering alone does not solve this. `active` is pre-filtered to due
 * queued/retryable commands, so a photo that got a 5xx (retryable, future
 * nextAttemptAt) simply drops out and the mark posts first, unlinked.
 *
 * Fails CLOSED on a missing row. "Row absent" and "row present with no link"
 * are different facts, and conflating them sends a command whose payload cannot
 * be built — which lands as a 422 carrying no server reason, and an unnamed 422
 * is terminal for the life of the install (see CLEARING_REFUSAL_REASONS).
 * Orphan commands are pruned instead (pruneOrphanCommands), so a false here is
 * always transient.
 *
 * The chain is acyclic and terminates: anchor (a required-angle photo, no
 * conditionMarkId) → mark → close-up. enqueueConditionMark refuses an anchor
 * that is itself a close-up, which is what keeps it that way.
 */
export function dependencyReady(
  session: DurableInspectionSession,
  command: OfflineCommand
): boolean {
  if (command.kind === 'upload-damage') {
    const mark = session.damages.find((item) => item.id === command.entityId);
    if (!mark) return false;
    if (!mark.anchorEvidenceId) return true;
    const anchor = session.evidence.find((item) => item.id === mark.anchorEvidenceId);
    return Boolean(anchor?.remoteId);
  }
  if (command.kind === 'upload-evidence') {
    const photo = session.evidence.find((item) => item.id === command.entityId);
    if (!photo) return false;
    if (!photo.conditionMarkId) return true;
    const mark = session.damages.find((item) => item.id === photo.conditionMarkId);
    return Boolean(mark?.remoteId);
  }
  if (command.kind === 'delete-damage') {
    // There is nothing to delete until the mark has a server id. If its upload
    // ends `blocked` the row never reached the database at all, and
    // settleRemovedMarks retires both the tombstone and this command.
    const mark = session.damages.find((item) => item.id === command.entityId);
    if (!mark) return false;
    return Boolean(mark.remoteId);
  }
  return true;
}

export function nextEligibleCommand(
  session: DurableInspectionSession,
  commands: OfflineCommand[],
  now: Date
): OfflineCommand | null {
  const active = commands
    .filter(
      (command) =>
        (command.status === 'queued' ||
          command.status === 'retryable' ||
          command.status === 'needs_attention') &&
        isDue(command, now)
    )
    .sort(
      (a, b) =>
        commandPriority[a.kind] - commandPriority[b.kind] ||
        a.createdAt.localeCompare(b.createdAt)
    );
  if (!session.token) {
    return active.find((command) => command.kind === 'mint-token') ?? null;
  }
  const upload = active.find(
    (command) =>
      (command.kind === 'upload-evidence' ||
        command.kind === 'upload-damage' ||
        command.kind === 'delete-damage') &&
      dependencyReady(session, command)
  );
  if (upload) return upload;

  // `delete-damage` is deliberately ABSENT from this barrier. It is `.every`
  // over ALL commands, not the active ones, so a delete that can never reach
  // `done` — a lost ACK whose retry answers 404, a mark whose upload blocked —
  // would bar save-fields, sign-inspection and confirm-workflow forever, and
  // that vehicle could never be signed. Removing a mark must not be able to
  // cost the driver the signature.
  const uploadsDone = commands
    .filter(
      (command) =>
        command.kind === 'upload-evidence' || command.kind === 'upload-damage'
    )
    .every((command) => command.status === 'done');
  if (!uploadsDone) return null;
  const save = active.find((command) => command.kind === 'save-fields');
  if (save) return save;
  const saveDone = commands
    .filter((command) => command.kind === 'save-fields')
    .every((command) => command.status === 'done');
  if (!saveDone) return null;
  const sign = active.find((command) => command.kind === 'sign-inspection');
  if (sign) return sign;
  const signDone = commands
    .filter((command) => command.kind === 'sign-inspection')
    .every((command) => command.status === 'done');
  if (!signDone) return null;
  // Feedback is optional telemetry. Persist and retry it, but never let it
  // delay the load's signed workflow transition—even when its retry is due.
  const confirmation = active.find(
    (command) => command.kind === 'confirm-workflow'
  );
  // A SKIP, never a failure. Until the driver asserts the whole stop is closed
  // out, this vehicle's confirm is passed over and the queue moves on — which
  // is the difference between the old behaviour and this one. Previously every
  // vehicle's confirm raced the load gate the moment its own signature landed,
  // the losers were refused, and the driver watched a healthy load turn red.
  // Sending nothing is what makes that impossible rather than merely rarer.
  //
  // Strictly AFTER the sign barrier above, so the ordering that releases the
  // signature is untouched, and `submit-feedback` still flows behind it: the
  // gate must not stall the queue, only this one command.
  if (confirmation && session.stopAssertedAt) return confirmation;
  return (
    active.find((command) => command.kind === 'submit-feedback') ?? null
  );
}

/**
 * Which SIDE of its requirement a refused command sits on.
 *
 * The workflow route answers `invalid_state` with both halves of the comparison
 * it just failed — `actualState` (where the load is) and `expectedState` (the
 * transition's from-state, i.e. what this command needed). The demo engine
 * sends the same pair. So the direction never has to be inferred from the
 * command name: it is read off the wire.
 *
 * - `ahead` — the load has already passed what this command needed. Whatever it
 *   was going to cause has been caused, by a sibling vehicle's confirm or
 *   another device. No retry can ever succeed. TERMINAL, exactly as before.
 * - `behind` — the load has not reached it yet. Something is still owed
 *   (`validate-vin`, in the case that found this), and the moment it lands this
 *   command becomes sendable. Terminating here is what stranded the stop.
 * - `unknown` — the payload did not carry a comparable pair, or names
 *   `Cancelled`, which is off the chain and is "not comparable" rather than
 *   "before everything". FAILS CLOSED to the old terminal behaviour: a refusal
 *   this build cannot place must not be softened on a guess.
 */
export function invalidStateDirection(
  detail: unknown
): 'ahead' | 'behind' | 'unknown' {
  if (typeof detail !== 'object' || detail === null) return 'unknown';
  const record = detail as Record<string, unknown>;
  const actual = asWorkflowState(record.actualState);
  const expected = asWorkflowState(record.expectedState);
  if (actual === null || expected === null) return 'unknown';
  const actualOrdinal = workflowStateOrdinal(actual);
  const expectedOrdinal = workflowStateOrdinal(expected);
  // -1 is `Cancelled`. Off the chain, so no comparison is meaningful.
  if (actualOrdinal < 0 || expectedOrdinal < 0) return 'unknown';
  return actualOrdinal < expectedOrdinal ? 'behind' : 'ahead';
}

function asWorkflowState(value: unknown): DriverWorkflowState | null {
  return typeof value === 'string' &&
    (DRIVER_WORKFLOW_STATES as readonly string[]).includes(value)
    ? (value as DriverWorkflowState)
    : null;
}

/**
 * "SOMETHING LOCAL HAS NOT HAPPENED YET" — keep retrying, forever if need be.
 *
 * A queued command can fail for a reason that is neither the server's nor the
 * network's: a template that has not cached, a sibling command whose result it
 * needs. Those are plain `Error`s and they must stay retryable, because the
 * thing they wait on genuinely arrives. `CLIENT_ERROR_CEILING` below would
 * otherwise retire them, and for a signed inspection that means losing the
 * driver's work rather than a retry.
 *
 * So the deliberate ones say so, by name, and the ceiling steps over them. An
 * error that does NOT carry this name is one nobody planned for — which is
 * exactly the population the ceiling exists to bound.
 */
export const PENDING_LOCAL_STATE = 'PendingLocalState';

export function pendingLocalStateError(message: string): Error {
  const error = new Error(message);
  error.name = PENDING_LOCAL_STATE;
  return error;
}

function isPendingLocalState(error: unknown): boolean {
  return error instanceof Error && error.name === PENDING_LOCAL_STATE;
}

/**
 * How many attempts a NON-NETWORK, NON-HTTP failure gets before it is retired
 * as a client fault instead of being retried as if the driver were offline.
 *
 * C-74 is what this is for. A multipart part shape the HTTP runtime had stopped
 * accepting threw while the request was being BUILT — no status, no socket, no
 * transport error — and the tail of `classifySyncFailure` called that
 * `network_unreachable`. A driver on full signal watched a signed pre-trip sit
 * in the outbox for eight attempts under "It will send automatically when your
 * connection returns", and it never could. An unbounded retry on a deterministic
 * local fault is not resilience: it is a lie told to the person holding the
 * phone, plus a battery cost.
 *
 * OPT-IN, and that is deliberate. The caller passes it; the default is today's
 * unbounded behaviour. The inspection queue does NOT opt in: `transport.ts`
 * and `sync.ts` deliberately throw plain `Error`s to keep `sign-inspection`
 * alive across a condition the driver can still satisfy ("Record the vehicle's
 * condition before signing."), and `blocked` is refused by `claimCommand` for
 * the life of the install — a ceiling there would cost a signature, not a
 * retry. Retiring those safely needs each such throw renamed via
 * `pendingLocalStateError`, which is a change to reviewed release-audited
 * files and is left for its own slice. PTI opts in: its own waiting-on-local
 * throws are named, and its `blocked` state has a driver-visible escape hatch.
 *
 * Metered on the command's lifetime `attempts`, which can already have been
 * spent on transport failures or 5xx. That makes the bound conservative rather
 * than exact — a first client fault after four flaps retires immediately — and
 * that is the right direction: a deterministic local fault does not become
 * survivable because the radio was bad earlier.
 */
export const CLIENT_ERROR_CEILING = 3;

export function retryDelayMs(attempts: number): number {
  return Math.min(5 * 60_000, 1_000 * 2 ** Math.min(Math.max(attempts - 1, 0), 9));
}

/**
 * The longest wait this client will accept from a server's `Retry-After`.
 *
 * Three times the local curve's own 5-minute ceiling, because the ask is a
 * measured instruction rather than a guess and deserves the wider room — but
 * still BOUNDED. A limiter that answers `Retry-After: 3600` (or a proxy that
 * invents one) would otherwise take a driver's outbox dark for an hour with no
 * visible cause and no lever: the retry timer is armed off `nextAttemptAt`, so
 * nothing but a foregrounding, a radio flip or a Sync tap would wake it.
 *
 * Capping CAN undercut an extreme ask, and that is accepted knowingly: the
 * request that follows simply meets the limiter again and gets a fresh —
 * likewise capped — wait, so the client converges on the server's rate instead
 * of guessing at it, one bounded probe at a time.
 */
export const RETRY_AFTER_CEILING_MS = 15 * 60_000;

/**
 * The backoff for a rate-limited/unavailable attempt, honouring the server.
 *
 * `rateLimitedResponse` (src/lib/rate-limit.ts) sends `Retry-After: <seconds>`
 * with every 429 and the client had been throwing it away — computing
 * `retryDelayMs(attempts)` instead, which at attempt 1 is ONE SECOND against a
 * per-minute bucket. That is a client arguing with a limiter it was told the
 * answer by, and every argument it loses costs the driver another refused
 * upload.
 *
 * NEVER SHORTER than the local curve. `Math.max`, not a replacement: the curve
 * encodes what this client has learned about its own failure modes, and a
 * server (or a proxy in front of it) asking for less must not be able to talk
 * the client into hammering harder than it would have on its own.
 *
 * Applied to the whole 429-or-5xx branch rather than 429 alone. A 503 carrying
 * `Retry-After` is equally RFC-legal, `retryAfterSeconds` is null unless a
 * header was actually read, and honouring one we were sent is strictly more
 * correct than discarding it because of the status it arrived beside.
 */
export function honoredRetryDelayMs(
  attempts: number,
  retryAfterSeconds: number | null
): number {
  const curve = retryDelayMs(attempts);
  if (retryAfterSeconds === null) return curve;
  return Math.max(curve, Math.min(retryAfterSeconds * 1_000, RETRY_AFTER_CEILING_MS));
}

export function classifySyncFailure(
  error: unknown,
  attempts: number,
  now: Date = new Date(),
  /** Consecutive refusals so far, NOT lifetime attempts. See the ceiling. */
  refusalAttempts = 0,
  /**
   * Attempts a non-HTTP, non-transport failure gets before it is retired as a
   * client fault. `null` keeps the historic unbounded behaviour — see
   * `CLIENT_ERROR_CEILING` for which queue opts in and why the other does not.
   */
  clientErrorCeiling: number | null = null
): SyncFailureDecision {
  if (error instanceof ApiRequestError) {
    if (error.status === 401) {
      return {
        status: 'blocked',
        errorCode: 'authentication_required',
        nextAttemptAt: null,
        stopRun: true,
        reason: error.reason,
        detail: error.body,
      };
    }
    if (error.status === 403) {
      return {
        status: 'blocked',
        errorCode: 'permission_denied',
        nextAttemptAt: null,
        stopRun: false,
        reason: error.reason,
        detail: error.body,
      };
    }
    if (error.status === 429 || error.status >= 500) {
      return {
        status: 'retryable',
        errorCode: `http_${error.status}`,
        // The SERVER's ask wins when it is longer than ours. See
        // `honoredRetryDelayMs` — this is the only place a 429's own header can
        // reach the durable `nextAttemptAt` the retry timer is armed from.
        nextAttemptAt: new Date(
          now.getTime() + honoredRetryDelayMs(attempts, error.retryAfterSeconds)
        ).toISOString(),
        stopRun: error.status === 429,
        reason: error.reason,
        detail: error.body,
      };
    }
    // A refusal that can still clear: either it NAMES a reason known to clear,
    // or it is an `invalid_state` from BEHIND its requirement — which clears the
    // moment the owed step lands. Ahead-of-requirement keeps the old terminal
    // answer, because nothing can make it succeed.
    const clears =
      error.reason !== null &&
      (CLEARING_REFUSAL_REASONS.has(error.reason) ||
        (error.reason === 'invalid_state' &&
          invalidStateDirection(error.body) === 'behind'));
    if (
      (error.status === 409 || error.status === 422) &&
      clears &&
      refusalAttempts < NEEDS_ATTENTION_REFUSAL_CEILING
    ) {
      return {
        status: 'needs_attention',
        errorCode: `http_${error.status}`,
        nextAttemptAt: new Date(now.getTime() + retryDelayMs(attempts)).toISOString(),
        // false, not true: the future nextAttemptAt already fails `isDue`, so
        // this command cannot be re-selected in the same pass. Stopping the run
        // would strand every sibling command behind one refusal.
        stopRun: false,
        reason: error.reason,
        detail: error.body,
      };
    }
    return {
      status: 'blocked',
      errorCode: `http_${error.status}`,
      nextAttemptAt: null,
      stopRun: false,
      reason: error.reason,
      detail: error.body,
    };
  }

  // NOT the network, and not a wait on local state either: a fault in this
  // build that the same command will meet again on every attempt. Retire it so
  // the driver is told something true and offered the escape hatch, rather than
  // being sent to look for a signal they already have (C-74).
  if (
    clientErrorCeiling !== null &&
    attempts >= clientErrorCeiling &&
    !isTransportFailure(error) &&
    !isPendingLocalState(error)
  ) {
    return {
      status: 'blocked',
      errorCode: 'client_error',
      nextAttemptAt: null,
      // false: one command's client fault must not stop the rest of the drain.
      stopRun: false,
      reason: 'client_error',
      detail: null,
    };
  }

  return {
    status: 'retryable',
    errorCode: 'network_unreachable',
    nextAttemptAt: new Date(now.getTime() + retryDelayMs(attempts)).toISOString(),
    stopRun: true,
    reason: null,
    detail: null,
  };
}
