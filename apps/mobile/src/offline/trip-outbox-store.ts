/** Tenant-scoped durable storage for native Trip execution commands. */
import Storage from 'expo-sqlite/kv-store';
import type {
  TripExecutionIntent,
  TripExecutionOutbox,
  TripOutboxScope,
} from './trip-outbox-types';

let writeQueue: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();

export const TRIP_SETTLED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function storageKey(scope: TripOutboxScope): string {
  if (!scope.userId || !scope.orgId) {
    throw new Error('Trip commands require an authenticated organization scope.');
  }
  return `billingclerk.trip.outbox.v1:${encodeURIComponent(scope.orgId)}:${encodeURIComponent(scope.userId)}`;
}

export function emptyTripOutbox(): TripExecutionOutbox {
  return { version: 1, intents: {} };
}

export function localTripIntentId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function tripRequestId(id: string): string {
  return `ios-trip-${id}`.replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 120);
}

function normalizeIntent(intent: TripExecutionIntent): TripExecutionIntent {
  return {
    ...intent,
    loadId: intent.loadId ?? null,
    stopId: intent.stopId ?? null,
    movementId: intent.movementId ?? null,
    captureLocation: intent.captureLocation ?? false,
    location: intent.location ?? null,
    refusalAttempts: intent.refusalAttempts ?? 0,
    nextAttemptAt: intent.nextAttemptAt ?? null,
    errorCode: intent.errorCode ?? null,
    error: intent.error ?? null,
    reason: intent.reason ?? null,
    detail: intent.detail ?? null,
    blockedAuthenticationKey: intent.blockedAuthenticationKey ?? null,
    blockedUserId: intent.blockedUserId ?? null,
    receipt: intent.receipt ?? null,
    supersededAt: intent.supersededAt ?? null,
    supersededById: intent.supersededById ?? null,
    completedAt: intent.completedAt ?? null,
  };
}

async function readUnsafe(scope: TripOutboxScope): Promise<TripExecutionOutbox> {
  const raw = await Storage.getItem(storageKey(scope));
  if (!raw) return emptyTripOutbox();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new Error(
      'Saved Trip actions are unreadable. Keep the app installed and contact support.',
      { cause }
    );
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    (parsed as TripExecutionOutbox).version !== 1 ||
    typeof (parsed as TripExecutionOutbox).intents !== 'object' ||
    (parsed as TripExecutionOutbox).intents === null
  ) {
    throw new Error(
      'Saved Trip actions use an unsupported format. Keep the app installed and contact support.'
    );
  }
  const outbox = parsed as TripExecutionOutbox;
  outbox.intents = Object.fromEntries(
    Object.entries(outbox.intents).map(([key, intent]) => [
      key,
      normalizeIntent(intent),
    ])
  );
  return outbox;
}

export async function readTripOutbox(
  scope: TripOutboxScope
): Promise<TripExecutionOutbox> {
  let result!: TripExecutionOutbox;
  const operation = writeQueue.then(async () => {
    result = await readUnsafe(scope);
  });
  writeQueue = operation.catch(() => undefined);
  await operation;
  return result;
}

export async function mutateTripOutbox<T>(
  scope: TripOutboxScope,
  mutation: (outbox: TripExecutionOutbox) => T
): Promise<T> {
  let result!: T;
  const operation = writeQueue.then(async () => {
    const outbox = await readUnsafe(scope);
    result = mutation(outbox);
    await Storage.setItem(storageKey(scope), JSON.stringify(outbox));
    for (const listener of listeners) listener();
  });
  writeQueue = operation.catch(() => undefined);
  await operation;
  return result;
}

export function subscribeTripOutbox(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
