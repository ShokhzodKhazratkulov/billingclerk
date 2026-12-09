/**
 * What the driver command outbox DECIDES.
 *
 * ZERO server imports and ZERO durable-store imports (C-8), so every rule below
 * is asserted in node. `apps/mobile` runs vitest with `environment: 'node'` and
 * collects `*.test.ts` only — a `.tsx` screen cannot be rendered here at all —
 * so a decision left inside a component is a decision nothing can test. Same
 * exemption the Stop Workspace and the Today card already take.
 *
 * Four questions live here, and they are separable on purpose:
 *
 *  1. What state is this load ACTUALLY in, from the driver's side of the glass,
 *     once the intents this phone is holding are counted (`effectiveStopAction`).
 *  2. Which queued intent may go on the wire next (`nextEligibleIntent`).
 *  3. What a refusal means for a queued intent (`workflowRefusalOutcome`,
 *     `classifyDriverFailure`).
 *  4. What a finished stop owes next, with no second driver tap
 *     (`chainedWorkflowCommand`).
 */
import {
  DRIVER_WORKFLOW_COMMANDS,
  DRIVER_WORKFLOW_STATES,
  workflowStateOrdinal,
  transitionWorkflow,
  WORKFLOW_TRANSITIONS,
  type DriverWorkflowCommand,
  type DriverWorkflowState,
} from '@billingclerk/shared/mobile/workflow-contract';
import {
  classifySyncFailure,
  NEEDS_ATTENTION_REFUSAL_CEILING,
  type SyncFailureDecision,
} from '@/inspection/sync-contract';
import { stopActionForState, type StopAction } from '@/domain/stop';
import type { InspectionPhase } from '@/domain/types';
import type { DriverIntent, DriverIntentKind, DriverIntentStatus } from './driver-outbox-types';

// Re-exported so the outbox's existing consumers keep one import site for it.
export { workflowStateOrdinal };

/**
 * The identity of an intent's SUBJECT, across generations.
 *
 * Lives here, in the pure module, because two callers must agree on it exactly:
 * the store, which dedupes enqueues on it, and `chainProtectedDedupeKeys`, which
 * tells the pruner which tombstones a surviving confirmation could rebuild. A
 * format defined in one and rebuilt in the other protects nothing the day they
 * drift, and the only symptom is a command re-minted thirty days later.
 */
export function intentDedupeKey(
  loadId: string | null,
  kind: DriverIntentKind,
  entityKey: string | null
): string {
  return `${loadId ?? 'no-load'}:${kind}:${entityKey ?? 'load'}`;
}

/**
 * The nine states that form ONE linear chain. `Cancelled` is deliberately not
 * among them: it is off-chain, and an ordinal comparison that treats it as
 * "past Completed" would absorb a queued command into a cancelled load.
 */
// `workflowStateOrdinal` used to be defined HERE and is now imported from the
// shared contract. Two private orderings is exactly how the outbox's merged
// view and the inspection queue's refusal classifier would come to disagree
// about which side of its requirement a refused command sits on — and those two
// answers are opposite.

/** Position of a command on the chain. Already in chain order in the contract. */
export function workflowCommandOrdinal(command: DriverWorkflowCommand): number {
  return DRIVER_WORKFLOW_COMMANDS.indexOf(command);
}

/**
 * Statuses that ADVANCE the display.
 *
 * `needs_attention` and `blocked` are absent, and that absence is the guard
 * against the failure this whole merge could introduce. An optimistic UI that
 * kept advancing on a refusal would draw a workspace for a stop the server has
 * said the driver is not standing in — which is worse than the dead end it
 * replaces, because it is confident.
 */
const ADVANCING: ReadonlySet<DriverIntentStatus> = new Set([
  'queued',
  'syncing',
  'retryable',
]);

/** Statuses that OWE the driver an answer before anything else is drawn. */
const ATTENTION: ReadonlySet<DriverIntentStatus> = new Set([
  'needs_attention',
  'blocked',
]);

/** An intent that is neither settled nor retired. */
export function isLiveIntent(intent: DriverIntent): boolean {
  return intent.supersededAt === null && intent.status !== 'done';
}

/**
 * Vehicles this phone has reported missing and the office has not received.
 *
 * PURE, derived from the intents the provider already holds, rather than a
 * second async read of the store. Two readers of one durable fact on different
 * refresh schedules is how a row ends up drawing a report the queue delivered
 * ten seconds ago — and `vehicleAccountability` takes this as an injected set
 * precisely so it can stay free of the store.
 *
 * A `done` intent is excluded: once the report has landed the SERVER's exception
 * is the fact, and claiming local custody of it as well would double-count the
 * same report in two different states.
 */
export function locallyReportedVehicles(
  intents: readonly DriverIntent[]
): Set<string> {
  const reported = new Set<string>();
  for (const intent of intents) {
    if (!isLiveIntent(intent)) continue;
    if (intent.payload.kind !== 'vehicle-missing') continue;
    reported.add(intent.payload.value.vehicleId);
  }
  return reported;
}

export function workflowCommandOf(intent: DriverIntent): DriverWorkflowCommand | null {
  return intent.payload.kind === 'workflow' ? intent.payload.value.command : null;
}

/**
 * The state this load is in once the intents this phone holds are counted.
 *
 * Walked, not summed: from the server's state, repeatedly take whichever live
 * workflow intent departs from where we have got to. That is what lets a driver
 * who tapped Accept and then Arrived while offline see the workspace — two
 * queued intents chain into one two-step advance — without this function
 * knowing anything about how many commands there are.
 *
 * Bounded by the intent count, and the transition map only ever moves forward,
 * so it terminates.
 */
export function effectiveWorkflowState(
  serverState: DriverWorkflowState,
  intents: readonly DriverIntent[],
  mode: "native" | "external" = "native"
): DriverWorkflowState {
  const advancing = intents.filter(
    (intent) =>
      intent.supersededAt === null &&
      ADVANCING.has(intent.status) &&
      intent.payload.kind === 'workflow'
  );
  let state = serverState;
  for (let step = 0; step < advancing.length; step += 1) {
    const next = advancing.find((intent) => {
      const command = workflowCommandOf(intent);
      return command !== null && transitionWorkflow(state, command, mode).ok;
    });
    if (!next) break;
    const transition = transitionWorkflow(state, workflowCommandOf(next) as DriverWorkflowCommand, mode);
    if (!transition.ok) break;
    state = transition.state;
  }
  return state;
}

/**
 * A refusal the driver has to see, carried with everything needed to say why.
 *
 * `retryable: true` means the queue is still armed and "Try again" merely brings
 * the next attempt forward; false means nothing will move without the driver
 * changing the intent itself.
 */
export interface StopAttentionAction {
  kind: 'attention';
  command: DriverWorkflowCommand;
  reason: string | null;
  error: string | null;
  detail: unknown;
  retryable: boolean;
}

export type EffectiveStopAction = StopAction | StopAttentionAction;

/**
 * The single thing this stop is asking the driver to do, intents included.
 *
 * A refusal WINS over an optimistic advance. Both orders are defensible in the
 * abstract and only one is safe: showing the advanced screen and hiding the
 * refusal behind it leaves the driver working a stop the office has refused,
 * and the refusal is the only thing they can actually resolve.
 *
 * Earliest-on-the-chain refusal, not newest: if `arrive-pickup` is refused and
 * `validate-vin` is queued behind it, the arrive is the one blocking everything
 * and the VIN the driver typed is safe in the queue either way.
 */
export function effectiveStopAction(
  serverState: DriverWorkflowState,
  intents: readonly DriverIntent[],
  mode: "native" | "external" = "native"
): EffectiveStopAction {
  const refused = intents
    .filter(
      (intent) =>
        intent.supersededAt === null &&
        ATTENTION.has(intent.status) &&
        intent.payload.kind === 'workflow'
    )
    .sort(
      (a, b) =>
        workflowCommandOrdinal(workflowCommandOf(a) as DriverWorkflowCommand) -
        workflowCommandOrdinal(workflowCommandOf(b) as DriverWorkflowCommand)
    )[0];
  if (refused) {
    return {
      kind: 'attention',
      command: workflowCommandOf(refused) as DriverWorkflowCommand,
      reason: refused.reason,
      error: refused.error,
      detail: refused.detail,
      retryable: refused.status === 'needs_attention',
    };
  }
  return stopActionForState(effectiveWorkflowState(serverState, intents, mode), mode);
}

/**
 * What a `409 invalid_state` means for a queued command.
 *
 * REASON IT FROM THE SERVER CONTRACT, because the obvious reading is wrong.
 * `workflow-server.ts` consults its ledger on `(orgId, requestId)` BEFORE it
 * reads the state, and this outbox mints one requestId per intent and never
 * regenerates it. So a request of ours that reached the server and committed
 * comes back `{ ok: true, replayed: true }`, never a 409. An `invalid_state`
 * therefore proves our row is NOT in the ledger — this exact request never
 * committed.
 *
 * Which means `already-satisfied` is NOT the claim "our command applied". It is
 * the weaker and true claim: THE INTENT THIS COMMAND CARRIES IS ALREADY MET. The
 * driver asked for this load to be at `PickupArrived`; the server says it is at
 * `PickupArrived` or beyond. Someone else's device, an older install, or a
 * dispatcher got there first. Re-sending can only fail identically forever, and
 * the outcome the driver wanted exists. Settling it is honest; retrying is not.
 *
 * `validate-vin` is carved out because it is the one command carrying a
 * PER-VEHICLE assertion rather than only a load-level one — it sets
 * `workflow.vehicleId`. Absorbing it when a different vehicle was validated
 * would silently discard the driver's VIN check on the car in front of them. It
 * FAILS CLOSED on an unknown observed vehicle: a stale load snapshot must not be
 * allowed to vouch for a match it cannot see.
 */
export function workflowRefusalOutcome(input: {
  command: DriverWorkflowCommand;
  actualState: DriverWorkflowState | null;
  intendedVehicleId: string | null;
  observedVehicleId: string | null | undefined;
}): 'already-satisfied' | 'attention' {
  const { actualState } = input;
  if (actualState === null) return 'attention';
  const target = WORKFLOW_TRANSITIONS[input.command].to;
  const actualOrdinal = workflowStateOrdinal(actualState);
  // -1 is `Cancelled`, which is off-chain and never "past" anything.
  if (actualOrdinal < 0) return 'attention';
  if (actualOrdinal < workflowStateOrdinal(target)) return 'attention';
  if (input.command !== 'validate-vin') return 'already-satisfied';
  if (input.observedVehicleId === undefined) return 'attention';
  return input.observedVehicleId === input.intendedVehicleId
    ? 'already-satisfied'
    : 'attention';
}

/** Read `actualState` off a stored refusal `detail`, defensively. */
export function actualStateFromDetail(detail: unknown): DriverWorkflowState | null {
  if (typeof detail !== 'object' || detail === null) return null;
  const value = (detail as Record<string, unknown>).actualState;
  return typeof value === 'string' &&
    (DRIVER_WORKFLOW_STATES as readonly string[]).includes(value)
    ? (value as DriverWorkflowState)
    : null;
}

/**
 * How a failed send is recorded, for THIS queue.
 *
 * Delegates to `classifySyncFailure` — the house authority — and widens it in
 * exactly ONE place, `invalid_state`, which that function excludes by name.
 *
 * Its stated reason for the exclusion is quoted here because this slice deletes
 * the premise: "refused-then-advanced is the ordinary sequence (the driver taps
 * the button in the foreground, which mints a FRESH requestId, so the ledger
 * cannot absorb the queued replay)". There is no longer a foreground path that
 * mints a fresh requestId for these six commands — every one of them is enqueued
 * here with a stable id, so the ledger absorbs a replay and `invalid_state` no
 * longer means "someone raced me from this same phone".
 *
 * It is `needs_attention` rather than `retryable` because the driver may be the
 * one who has to resolve it, and rather than `blocked` because A5 requires a
 * refused command to stay revivable with an explicit Try again.
 *
 * THE CEILING IS RE-APPLIED HERE, and a test is the only reason it is: widening
 * a reason `classifySyncFailure` answers `blocked` for means that function never
 * evaluates its own budget for this case, so the first version of this wrapper
 * promoted a refusal that had failed forty times exactly as eagerly as one that
 * had failed once. That is the failure `sync-contract.ts` names in one line —
 * "without a ceiling, `needs_attention` is just `blocked` with a battery cost" —
 * reintroduced by the very code that quotes it. The constant is IMPORTED rather
 * than restated so the two budgets cannot drift apart.
 *
 * The genuinely hopeless case does not reach here at all — a refusal whose
 * `actualState` proves the intent already met is settled as a success by
 * `workflowRefusalOutcome` before classification runs.
 */
export function classifyDriverFailure(
  error: unknown,
  attempts: number,
  now: Date,
  refusalAttempts: number
): SyncFailureDecision {
  const decision = classifySyncFailure(error, attempts, now, refusalAttempts);
  if (
    decision.status === 'blocked' &&
    decision.errorCode === 'http_409' &&
    decision.reason === 'invalid_state' &&
    refusalAttempts < NEEDS_ATTENTION_REFUSAL_CEILING
  ) {
    return {
      ...decision,
      status: 'needs_attention',
      // Same curve every other refusal rides. A refusal with a null
      // `nextAttemptAt` is `blocked` wearing a different word — and the retry
      // timer that wakes the app reads exactly this field.
      nextAttemptAt: retryAtFor(attempts, now),
      stopRun: false,
    };
  }
  return decision;
}

/**
 * The backoff instant this attempt earns, borrowed from the house curve.
 *
 * Taken by asking `classifySyncFailure` for a decision it DOES soften (a 503 is
 * always `retryable`) at the same attempt count, rather than re-deriving
 * `retryDelayMs` here. One curve, one owner.
 */
function retryAtFor(attempts: number, now: Date): string {
  const retryable = classifySyncFailure(new Error('backoff'), attempts, now, 0);
  return (
    retryable.nextAttemptAt ?? new Date(now.getTime() + 60_000).toISOString()
  );
}

/**
 * Which loads still owe an unsent stop confirmation, injected from the layer
 * that can see BOTH stores.
 *
 * `confirm-pickup-inspection` and `confirm-delivery-inspection` do not live in
 * this outbox — they are minted per vehicle SESSION and ride the inspection
 * queue — so the ordering between the two queues cannot be read from either one
 * alone. The drain resolves it and passes the answer down, the same way
 * `offline-sync-provider` already injects observed load state into
 * `retireSupersededConfirms`.
 */
export interface DriverIntentGates {
  pendingPickupConfirmLoadIds: ReadonlySet<string>;
  pendingDeliveryConfirmLoadIds: ReadonlySet<string>;
}

const CONTENT_KINDS: ReadonlySet<DriverIntentKind> = new Set([
  'cod-report',
  'expense-claim',
  'vehicle-missing',
  'delay-report',
]);

function isDue(intent: DriverIntent, now: Date): boolean {
  return !intent.nextAttemptAt || new Date(intent.nextAttemptAt) <= now;
}

/**
 * Whether one intent may go on the wire, given everything else on its load.
 *
 * A SKIP, never a failure — `nextEligibleIntent` scans past an ineligible intent
 * and keeps looking, so one held command never stalls another load's queue.
 */
export function intentEligible(
  intent: DriverIntent,
  loadIntents: readonly DriverIntent[],
  gates: DriverIntentGates
): boolean {
  const command = workflowCommandOf(intent);
  if (command === null) return true;
  const ordinal = workflowCommandOrdinal(command);
  // The chain barrier. `.every` over ALL of this load's intents, not the active
  // ones, so an earlier command sitting on a backoff still holds the line —
  // sending `validate-vin` while `arrive-pickup` waits out a 5xx would put the
  // VIN on the wire against a load the server still thinks is `Acknowledged`.
  const earlierSettled = loadIntents.every((other) => {
    if (other.supersededAt !== null) return true;
    const otherCommand = workflowCommandOf(other);
    if (otherCommand === null) return true;
    if (workflowCommandOrdinal(otherCommand) >= ordinal) return true;
    return other.status === 'done';
  });
  if (!earlierSettled) return false;
  // CROSS-QUEUE. `start-transit` may not overtake the pickup confirmation that
  // has to precede it, and that confirmation is not in this store.
  if (
    command === 'start-transit' &&
    intent.loadId !== null &&
    gates.pendingPickupConfirmLoadIds.has(intent.loadId)
  ) {
    return false;
  }
  if (
    command === 'complete' &&
    intent.loadId !== null &&
    gates.pendingDeliveryConfirmLoadIds.has(intent.loadId)
  ) {
    return false;
  }
  return true;
}

/**
 * The next intent to send, or null.
 *
 * Content reports sort AHEAD of workflow commands. That is not cosmetic: the
 * server refuses `complete` with `cod_unresolved` until the COD report exists,
 * and a vehicle reported missing is information dispatch needs BEFORE the load
 * advances past the stop where it was not found. No barrier enforces either —
 * a blocked report must never be able to deadlock the load — so the ordering
 * does the work and the server's own gate is the backstop.
 */
export function nextEligibleIntent(
  intents: readonly DriverIntent[],
  gates: DriverIntentGates,
  now: Date
): DriverIntent | null {
  const byLoad = new Map<string, DriverIntent[]>();
  for (const intent of intents) {
    const key = intent.loadId ?? '';
    const bucket = byLoad.get(key) ?? [];
    bucket.push(intent);
    byLoad.set(key, bucket);
  }
  const active = intents
    .filter(
      (intent) =>
        intent.supersededAt === null &&
        (intent.status === 'queued' ||
          intent.status === 'retryable' ||
          intent.status === 'needs_attention') &&
        isDue(intent, now)
    )
    .sort((a, b) => {
      const family =
        (CONTENT_KINDS.has(a.kind) ? 0 : 1) - (CONTENT_KINDS.has(b.kind) ? 0 : 1);
      if (family !== 0) return family;
      const commandA = workflowCommandOf(a);
      const commandB = workflowCommandOf(b);
      if (commandA && commandB) {
        const chain =
          workflowCommandOrdinal(commandA) - workflowCommandOrdinal(commandB);
        if (chain !== 0) return chain;
      }
      return a.createdAt.localeCompare(b.createdAt);
    });
  return (
    active.find((intent) =>
      intentEligible(intent, byLoad.get(intent.loadId ?? '') ?? [], gates)
    ) ?? null
  );
}

/**
 * The command a CLOSED-OUT stop still owes, so the driver never taps it.
 *
 * §18 item 16: "the last signed stop ends driver work without another status
 * action". The composite server command was retired by owner decision (#369) and
 * is NOT coming back — the two-step machine stays exactly as it is. What is
 * removed here is the driver's TAP, by enqueuing the second step from the sync
 * layer the moment the first one lands.
 *
 * The AUTHORITY is the confirmation reaching `done`, not a fresh read of the
 * server. A `done` confirm means the server applied `confirm-*-inspection`, so
 * the load is at `PickupInspected`/`DeliveryInspected` by definition. Waiting
 * for the loads query to come back and say so instead would leave the chain
 * unfired until the next sync trigger, which on a phone in a cradle can be the
 * next time the driver opens the app — exactly the wait this removes.
 *
 * The observed state is therefore a VETO, never the trigger: it speaks only when
 * it proves the follow-on already happened, which is what makes a relaunch
 * mid-chain safe even if the intent row has been pruned. `undefined` — no
 * observation at all — vetoes nothing, because `enqueueIfAbsent` is idempotent
 * and the server's ledger is replay-safe underneath it.
 */
export function chainedWorkflowCommand(
  phase: InspectionPhase,
  observedState: DriverWorkflowState | undefined,
  /**
   * Whether the load is still in the driver's last-known loads payload.
   *
   * REQUIRED, and it closes a hole the veto alone could not. `observedState`
   * being `undefined` vetoes nothing — deliberately, so the chain can fire in
   * the same pass the confirmation lands, before the loads query has refetched.
   * But `undefined` is also what an ABSENT load looks like, so the two cases
   * were indistinguishable and the veto was inert for exactly the loads it most
   * needed to stop.
   *
   * Reason about the offline case, because it is the one that decides this: the
   * loads query is backed by the offline snapshot (`cachedApiRequest`), so a
   * driver with no signal still holds their last-known list. A load MISSING
   * from it is one the server stopped assigning to this driver — delivered,
   * reassigned, cancelled — not one we merely cannot see right now. The single
   * genuinely-unknown case is a cold install with no snapshot at all, where the
   * list is empty and nothing chains; that is correct rather than merely safe,
   * because a driver with no loads has no stop to close out either.
   */
  loadIsActive: boolean
): DriverWorkflowCommand | null {
  // Not active means nothing to chain. This is the direction that matters: the
  // inspection store never prunes a landed confirm, so without it a load that
  // left the payload long ago keeps offering the chain a reason to fire.
  if (!loadIsActive) return null;
  const command: DriverWorkflowCommand =
    phase === 'Pickup' ? 'start-transit' : 'complete';
  if (observedState === undefined) return command;
  if (observedState === 'Cancelled') return null;
  const target = WORKFLOW_TRANSITIONS[command].to;
  return workflowStateOrdinal(observedState) >= workflowStateOrdinal(target)
    ? null
    : command;
}

/**
 * The dedupe keys a landed confirmation is capable of re-creating.
 *
 * Handed to the pruner so a `done` tombstone cannot be collected while the
 * thing that would re-mint it still exists — see `pruneSettledIntents`.
 */
export function chainProtectedDedupeKeys(
  landed: readonly { loadId: string; phase: InspectionPhase }[]
): Set<string> {
  const keys = new Set<string>();
  for (const observation of landed) {
    const command = observation.phase === 'Pickup' ? 'start-transit' : 'complete';
    // Built through the SHARED function, never restated inline.
    keys.add(intentDedupeKey(observation.loadId, 'workflow', command));
  }
  return keys;
}

/** The counters both queues report, and the fold, live in their own module
 *  (600-LOC ratchet). This stays the import surface every caller already uses. */
export { mergeLoadSyncCounts } from './load-sync-counts';
export type { LoadSyncCounts, RefusalReasonStatus } from './load-sync-counts';
