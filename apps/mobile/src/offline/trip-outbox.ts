/** Durable operations for native Trip execution intents. */
import { currentActorScope } from '@/lib/actor-scope';
import { shouldResumeBlockedRow } from '@/inspection/auth-resume';
import type {
  MobileTripExecutionCommand,
  MobileTripExecutionReceipt,
} from '@billingclerk/shared/mobile/trip-execution-contract';
import type { MobileTripWorkTrip } from '@billingclerk/shared/mobile/trip-work-contract';
import {
  isLiveTripIntent,
  projectedTripVersion,
  reviewTripIntentAgainstSnapshot,
  tripIntentMayBeReviewed,
  tripIntentDedupeKey,
} from './trip-outbox-contract';
import {
  localTripIntentId,
  mutateTripOutbox,
  readTripOutbox,
  subscribeTripOutbox,
  TRIP_SETTLED_RETENTION_MS,
  tripRequestId,
} from './trip-outbox-store';
import type {
  TripExecutionIntent,
  TripOutboxScope,
} from './trip-outbox-types';

export { subscribeTripOutbox };

export interface EnqueueTripExecutionInput {
  tripId: string;
  loadId?: string | null;
  stopId?: string | null;
  movementId?: string | null;
  command: MobileTripExecutionCommand;
  snapshotVersion: number;
  deviceId: string;
  clientTimestamp: string;
  captureLocation: boolean;
  location: {
    lat: number;
    lng: number;
    accuracy: number | null;
  } | null;
}

function validateInput(input: EnqueueTripExecutionInput): void {
  if (!input.tripId || !input.deviceId) {
    throw new Error('Trip action identity is incomplete.');
  }
  if (!Number.isSafeInteger(input.snapshotVersion) || input.snapshotVersion < 0) {
    throw new Error('Trip version is invalid. Refresh the Trip before continuing.');
  }
  const stopCommand = input.command === 'arrive_stop' || input.command === 'depart_stop';
  const movementCommand =
    input.command === 'pickup_movement' || input.command === 'deliver_movement';
  if (stopCommand !== Boolean(input.stopId)) {
    throw new Error('Trip stop action scope is incomplete.');
  }
  if (movementCommand !== Boolean(input.movementId)) {
    throw new Error('Trip movement action scope is incomplete.');
  }
  if (movementCommand && !input.loadId) {
    throw new Error('Trip movement load scope is incomplete.');
  }
  if (!Number.isFinite(Date.parse(input.clientTimestamp))) {
    throw new Error('Trip action timestamp is invalid.');
  }
}

function rearm(intent: TripExecutionIntent, now: string): void {
  // Only an ambiguous transport retry keeps the exact request/body generation.
  // Refusals retain their evidence until the dedicated retry/review path acts.
  if (intent.status !== 'retryable') return;
  intent.status = 'queued';
  intent.nextAttemptAt = null;
  intent.errorCode = null;
  intent.error = null;
  intent.reason = null;
  intent.detail = null;
  intent.updatedAt = now;
}

export async function enqueueTripExecution(
  scope: TripOutboxScope,
  input: EnqueueTripExecutionInput
): Promise<{ intent: TripExecutionIntent; created: boolean }> {
  validateInput(input);
  return mutateTripOutbox(scope, (outbox) => {
    const dedupeKey = tripIntentDedupeKey({
      tripId: input.tripId,
      command: input.command,
      stopId: input.stopId ?? null,
      movementId: input.movementId ?? null,
    });
    const existing = Object.values(outbox.intents)
      .filter(
        (intent) =>
          intent.dedupeKey === dedupeKey && isLiveTripIntent(intent)
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .at(-1);
    if (existing) {
      rearm(existing, new Date().toISOString());
      return { intent: { ...existing }, created: false };
    }
    const id = localTripIntentId();
    const now = new Date().toISOString();
    const expectedVersion = projectedTripVersion(
      input.tripId,
      input.snapshotVersion,
      Object.values(outbox.intents)
    );
    const intent: TripExecutionIntent = {
      id,
      dedupeKey,
      tripId: input.tripId,
      loadId: input.loadId ?? null,
      stopId: input.stopId ?? null,
      movementId: input.movementId ?? null,
      command: input.command,
      requestId: tripRequestId(id),
      workflowCapability: "driver-workflow-v2",
      expectedVersion,
      deviceId: input.deviceId,
      clientTimestamp: input.clientTimestamp,
      captureLocation: input.captureLocation,
      location: input.location,
      status: 'queued',
      attempts: 0,
      refusalAttempts: 0,
      nextAttemptAt: null,
      errorCode: null,
      error: null,
      reason: null,
      detail: null,
      blockedAuthenticationKey: null,
      blockedUserId: null,
      receipt: null,
      supersededAt: null,
      supersededById: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };
    outbox.intents[id] = intent;
    return { intent: { ...intent }, created: true };
  });
}

export async function listTripIntents(
  scope: TripOutboxScope
): Promise<TripExecutionIntent[]> {
  return Object.values((await readTripOutbox(scope)).intents);
}

export async function recoverInterruptedTripIntents(
  scope: TripOutboxScope
): Promise<number> {
  return mutateTripOutbox(scope, (outbox) => {
    let recovered = 0;
    for (const intent of Object.values(outbox.intents)) {
      if (!isLiveTripIntent(intent)) continue;
      if (intent.status !== 'syncing') continue;
      intent.status = 'queued';
      intent.updatedAt = new Date().toISOString();
      recovered += 1;
    }
    return recovered;
  });
}

export async function claimTripIntent(
  scope: TripOutboxScope,
  intentId: string
): Promise<TripExecutionIntent | null> {
  return mutateTripOutbox(scope, (outbox) => {
    const intent = outbox.intents[intentId];
    if (
      !intent ||
      intent.status === 'done' ||
      intent.status === 'blocked' ||
      intent.status === 'syncing' ||
      !isLiveTripIntent(intent)
    ) {
      return null;
    }
    intent.status = 'syncing';
    intent.attempts += 1;
    intent.nextAttemptAt = null;
    intent.errorCode = null;
    intent.error = null;
    intent.reason = null;
    intent.detail = null;
    intent.updatedAt = new Date().toISOString();
    return { ...intent };
  });
}

export async function completeTripIntent(
  scope: TripOutboxScope,
  intentId: string,
  receipt: MobileTripExecutionReceipt
): Promise<void> {
  await mutateTripOutbox(scope, (outbox) => {
    const intent = outbox.intents[intentId];
    if (!intent) return;
    const now = new Date().toISOString();
    intent.status = 'done';
    intent.receipt = receipt;
    intent.nextAttemptAt = null;
    intent.errorCode = null;
    intent.error = null;
    intent.reason = null;
    intent.detail = null;
    intent.refusalAttempts = 0;
    intent.blockedAuthenticationKey = null;
    intent.blockedUserId = null;
    intent.updatedAt = now;
    intent.completedAt = now;
  });
}

export async function deferTripIntent(
  scope: TripOutboxScope,
  intentId: string,
  patch: {
    status: 'retryable' | 'needs_attention' | 'blocked';
    nextAttemptAt: string | null;
    errorCode: string;
    error: string;
    reason: string | null;
    detail: unknown;
    refusalAttempts: number;
    blockedAuthenticationKey: string | null;
  }
): Promise<void> {
  await mutateTripOutbox(scope, (outbox) => {
    const intent = outbox.intents[intentId];
    if (!intent) return;
    Object.assign(intent, patch, {
      // Taken from the scope this document is keyed by, so the owner of a
      // blocked row can never disagree with the document holding it.
      blockedUserId: patch.blockedAuthenticationKey ? scope.userId : null,
      updatedAt: new Date().toISOString(),
    });
  });
}

export async function nextTripRetryAt(
  scope: TripOutboxScope
): Promise<string | null> {
  const intents = await listTripIntents(scope);
  return (
    intents
      .filter(
        (intent) =>
          isLiveTripIntent(intent) &&
          (intent.status === 'retryable' || intent.status === 'needs_attention') &&
          intent.nextAttemptAt !== null
      )
      .map((intent) => intent.nextAttemptAt as string)
      .sort()[0] ?? null
  );
}

export async function clearTripRefusalBackoff(
  scope: TripOutboxScope,
  tripId?: string
): Promise<number> {
  return mutateTripOutbox(scope, (outbox) => {
    let cleared = 0;
    for (const intent of Object.values(outbox.intents)) {
      if (!isLiveTripIntent(intent)) continue;
      if (intent.status !== 'needs_attention' || intent.nextAttemptAt === null) {
        continue;
      }
      if (tripId && intent.tripId !== tripId) continue;
      intent.nextAttemptAt = null;
      intent.updatedAt = new Date().toISOString();
      cleared += 1;
    }
    return cleared;
  });
}

/**
 * The Trip queue's half of the 401 recovery. Same rule, same predicate, and the
 * same reason as `resumeAuthenticationIntents` in `driver-outbox.ts` — a Trip
 * arrival or delivery parked on one expired cookie was terminal for the life of
 * the install.
 */
export async function resumeAuthenticationTripIntents(
  scope: TripOutboxScope,
  authenticationKey: string
): Promise<number> {
  return mutateTripOutbox(scope, (outbox) => {
    let resumed = 0;
    for (const intent of Object.values(outbox.intents)) {
      if (intent.supersededAt !== null) continue;
      if (!shouldResumeBlockedRow(intent, authenticationKey, scope.userId)) {
        continue;
      }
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

export type ReviewedTripIntentResult =
  | { outcome: 'replaced'; replacement: TripExecutionIntent; message: string }
  | { outcome: 'satisfied' | 'obsolete'; replacement: null; message: string };

/**
 * Retires a terminal generation only after the caller fetched `/work` from the
 * network. The old row and every speculative descendant remain as tombstones;
 * only a still-applicable action gets a new request id and fresh CAS version.
 */
export async function reviewBlockedTripExecution(
  scope: TripOutboxScope,
  input: {
    intentId: string;
    freshTrip: MobileTripWorkTrip | null;
    deviceId: string;
    clientTimestamp: string;
    location: TripExecutionIntent['location'];
    /** Proof supplied only by the direct cache:no-store `/work` review path. */
    reviewSource: 'network-no-store';
  }
): Promise<ReviewedTripIntentResult> {
  if (!input.deviceId || !Number.isFinite(Date.parse(input.clientTimestamp))) {
    throw new Error('Trip review identity is incomplete.');
  }
  if (input.reviewSource !== 'network-no-store') {
    throw new Error('Trip replacement requires a fresh network review.');
  }
  return mutateTripOutbox<ReviewedTripIntentResult>(scope, (outbox) => {
    const intent = outbox.intents[input.intentId];
    if (!intent || !tripIntentMayBeReviewed(intent)) {
      throw new Error('This Trip action cannot be replaced. Retry or contact dispatch.');
    }
    const live = Object.values(outbox.intents).filter(
      (row) => row.tripId === intent.tripId && isLiveTripIntent(row)
    );
    const unresolvedPredecessor = live.find(
      (row) =>
        row.id !== intent.id &&
        row.expectedVersion < intent.expectedVersion &&
        row.status !== 'done'
    );
    if (unresolvedPredecessor) {
      throw new Error('An earlier Trip action still needs attention first.');
    }
    const decision = reviewTripIntentAgainstSnapshot(intent, input.freshTrip);
    if (
      decision.kind === 'replace' &&
      (!input.freshTrip || input.freshTrip.version < intent.expectedVersion)
    ) {
      throw new Error('The updated Trip plan is not visible yet. Refresh and review again.');
    }

    const now = new Date().toISOString();
    const descendants = live.filter(
      (row) => row.expectedVersion >= intent.expectedVersion
    );
    let replacement: TripExecutionIntent | null = null;
    if (decision.kind === 'replace' && input.freshTrip) {
      const id = localTripIntentId();
      replacement = {
        ...intent,
        id,
        requestId: tripRequestId(id),
        workflowCapability: "driver-workflow-v2",
        expectedVersion: input.freshTrip.version,
        deviceId: input.deviceId,
        clientTimestamp: input.clientTimestamp,
        location: intent.captureLocation ? input.location : null,
        status: 'queued',
        attempts: 0,
        refusalAttempts: 0,
        nextAttemptAt: null,
        errorCode: null,
        error: null,
        reason: null,
        detail: null,
        blockedAuthenticationKey: null,
        blockedUserId: null,
        receipt: null,
        supersededAt: null,
        supersededById: null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      };
    }
    for (const row of descendants) {
      row.supersededAt = now;
      row.supersededById = row.id === intent.id ? replacement?.id ?? null : null;
      row.updatedAt = now;
    }
    if (replacement) {
      outbox.intents[replacement.id] = replacement;
      return {
        outcome: 'replaced' as const,
        replacement: { ...replacement },
        message: 'The updated Trip was reviewed and the action was saved again.',
      };
    }
    if (decision.kind === 'replace') {
      throw new Error('The updated Trip action could not be regenerated.');
    }
    return {
      outcome: decision.kind,
      replacement: null,
      message: decision.message,
    };
  });
}

/** Keeps exact replay tombstones for 30 days, then bounds the tenant document. */
export async function pruneSettledTripIntents(
  scope: TripOutboxScope,
  now: number = Date.now()
): Promise<number> {
  return mutateTripOutbox(scope, (outbox) => {
    const cutoff = now - TRIP_SETTLED_RETENTION_MS;
    let pruned = 0;
    for (const [key, intent] of Object.entries(outbox.intents)) {
      const settledAt = intent.completedAt ?? intent.supersededAt;
      if (!settledAt || new Date(settledAt).getTime() >= cutoff) continue;
      delete outbox.intents[key];
      pruned += 1;
    }
    return pruned;
  });
}


/**
 * PURGE every queued Trip execution intent — DEMO cold start only.
 *
 * The sibling of `purgeDemoDriverOutbox` (`driver-outbox.ts`),
 * `purgeDemoInspectionStore` and `purgeDemoPtiDrafts`, for the same defect
 * (C-48): the demo's fixture state is in-memory and resets on every mount,
 * while this document is SQLite and does not. An intent left behind by a prior
 * demo session drains against a trip snapshot the reset has already rewound,
 * and its refusal is one the tester cannot connect to anything they did.
 *
 * Takes NO scope, unlike every other entry point here, because its one caller
 * (`use-demo-outbox-reset.ts`) runs inside `app-provider` before the demo
 * context exists. It reads the scope the provider binds during render
 * (`actor-scope.ts`) and does nothing when there is none — a device with no
 * bound actor has no document under this key to purge.
 *
 * `isDemo` gates it: UNREACHABLE for a real session no matter what a caller
 * passes — see `trip-outbox.test.ts`.
 */
export async function purgeDemoTripOutbox(isDemo: boolean): Promise<number> {
  if (!isDemo) return 0;
  const scope = currentActorScope();
  if (!scope) return 0;
  return mutateTripOutbox(scope, (outbox) => {
    const purged = Object.keys(outbox.intents).length;
    outbox.intents = {};
    return purged;
  });
}
