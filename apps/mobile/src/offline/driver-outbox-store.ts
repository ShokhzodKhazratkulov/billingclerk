/**
 * The driver outbox's DOCUMENT: storage, the single writer, and the migration
 * seam. Nothing here knows what an intent means.
 *
 * Split out of `driver-outbox.ts` when that file crossed this repository's
 * 600-line ceiling. A SPLIT, not a bump, and the seam is the real one: this is
 * the layer that talks to `expo-sqlite`, and everything above it is operations
 * over a plain object. `driver-outbox.ts` re-exports all of it, so every
 * existing import keeps working — the move is not a migration.
 */
import Storage from 'expo-sqlite/kv-store';
import {
  actorScopedKey,
  adoptUnscopedDocument,
  requireActorScope,
} from '@/lib/actor-scope';
import type { DriverIntentKind, DriverOutbox } from './driver-outbox-types';

/**
 * The UNSCOPED key this store used to write, kept only so
 * `adoptUnscopedDocument` can hand a pre-upgrade device's queued commands to the
 * first actor that signs in. Every read and write goes through `documentKey`.
 */
const STORAGE_KEY = 'billingclerk.driver.outbox.v1';

/** Per-actor, for the reason `src/lib/actor-scope.ts` documents in full. */
function documentKey(): string {
  return actorScopedKey(STORAGE_KEY, requireActorScope('Saved driver commands'));
}
let writeQueue: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();

/**
 * How long a settled row is kept.
 *
 * `done` and superseded intents are TOMBSTONES, not garbage: `enqueueIfAbsent`
 * reads them, and it is what stops the auto-chain re-enqueuing `start-transit`
 * every time the app relaunches. They are pruned eventually only so the document
 * cannot grow without bound on a phone that never reinstalls.
 *
 * Losing a tombstone is NOT survivable on its own, which is why
 * `pruneSettledIntents` refuses to collect one whose re-mint source still
 * exists. The age limit only ever applies to rows nothing can rebuild.
 */
export const SETTLED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export function emptyOutbox(): DriverOutbox {
  return { version: 1, intents: {} };
}

export function localIntentId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * The idempotency key the servers store.
 *
 * Shaped to the schema every one of these endpoints enforces:
 * `/^[A-Za-z0-9._:-]+$/`, at least 8 characters, at most 120 (the workflow
 * route's limit — the tightest of the five, so satisfying it satisfies all).
 */
export function driverRequestId(kind: DriverIntentKind, id: string): string {
  return `ios-${kind}-${id}`.replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 120);
}

async function readOutboxUnsafe(): Promise<DriverOutbox> {
  const raw = await adoptUnscopedDocument(Storage, STORAGE_KEY, documentKey());
  if (!raw) return emptyOutbox();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new Error(
      'Saved driver commands are unreadable. Keep the app installed and contact support.',
      { cause }
    );
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    (parsed as DriverOutbox).version !== 1 ||
    typeof (parsed as DriverOutbox).intents !== 'object' ||
    (parsed as DriverOutbox).intents === null
  ) {
    throw new Error(
      'Saved driver commands use an unsupported format. Keep the app installed and contact support.'
    );
  }
  const outbox = parsed as DriverOutbox;
  // THIS is the migration seam, and it is the only one. Every additive field
  // needs an explicit `?? null` here or a row written by an older build reads
  // back `undefined` while the type claims `string | null` — the cast above
  // guarantees tsc never sees it, and no fixture-seeded unit test would either.
  outbox.intents = Object.fromEntries(
    Object.entries(outbox.intents).map(([key, intent]) => [
      key,
      {
        ...intent,
        nextAttemptAt: intent.nextAttemptAt ?? null,
        errorCode: intent.errorCode ?? null,
        error: intent.error ?? null,
        reason: intent.reason ?? null,
        detail: intent.detail ?? null,
        refusalAttempts: intent.refusalAttempts ?? 0,
        blockedAuthenticationKey: intent.blockedAuthenticationKey ?? null,
        blockedUserId: intent.blockedUserId ?? null,
        supersededAt: intent.supersededAt ?? null,
        completedAt: intent.completedAt ?? null,
      },
    ])
  );
  return outbox;
}

export async function readDriverOutbox(): Promise<DriverOutbox> {
  let result!: DriverOutbox;
  const operation = writeQueue.then(async () => {
    result = await readOutboxUnsafe();
  });
  writeQueue = operation.catch(() => undefined);
  await operation;
  return result;
}

export async function mutateDriverOutbox<T>(
  mutation: (outbox: DriverOutbox) => T
): Promise<T> {
  let result!: T;
  const operation = writeQueue.then(async () => {
    const outbox = await readOutboxUnsafe();
    result = mutation(outbox);
    await Storage.setItem(documentKey(), JSON.stringify(outbox));
    for (const listener of listeners) listener();
  });
  writeQueue = operation.catch(() => undefined);
  await operation;
  return result;
}

export async function waitForDriverOutbox(): Promise<void> {
  await writeQueue;
}

export function subscribeDriverOutbox(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
