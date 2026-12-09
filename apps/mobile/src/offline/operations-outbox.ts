import Storage from 'expo-sqlite/kv-store';
import * as Network from 'expo-network';
import { currentActorScope } from '@/lib/actor-scope';
import { apiRequest } from '@/lib/api';
import { ApiRequestError } from '@/lib/api-error';
import { operationsMessageResponseSchema } from '@/lib/schemas';

const STORAGE_KEY_PREFIX = 'billingclerk.operations-outbox.v2';
let writeQueue: Promise<void> = Promise.resolve();

export interface OperationsOutboxScope {
  userId: string;
  orgId: string;
}

export interface QueuedOperationsMessage {
  requestId: string;
  driverId?: string;
  loadId?: string;
  body: string;
  status: 'queued' | 'blocked';
  attempts: number;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

interface OperationsOutbox {
  version: 1;
  messages: Record<string, QueuedOperationsMessage>;
}

export type DurableMessageSendResult =
  | {
      queued: false;
      conversationId: string;
      messageId: string;
      targetDriverId: string;
      replayed: boolean;
    }
  | { queued: true; requestId: string };

function emptyOutbox(): OperationsOutbox {
  return { version: 1, messages: {} };
}

function storageKey(scope: OperationsOutboxScope): string {
  if (!scope.userId || !scope.orgId) {
    throw new Error(
      'Operations outbox requires an authenticated user and organization.'
    );
  }
  return `${STORAGE_KEY_PREFIX}:${encodeURIComponent(scope.orgId)}:${encodeURIComponent(scope.userId)}`;
}

async function readOutboxUnsafe(
  scope: OperationsOutboxScope
): Promise<OperationsOutbox> {
  const raw = await Storage.getItem(storageKey(scope));
  if (!raw) return emptyOutbox();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'version' in parsed &&
      parsed.version === 1 &&
      'messages' in parsed &&
      typeof parsed.messages === 'object' &&
      parsed.messages !== null
    ) {
      return parsed as OperationsOutbox;
    }
  } catch (cause) {
    throw new Error(
      'Saved operations messages are unreadable. Keep the app installed and contact support.',
      { cause }
    );
  }
  throw new Error(
    'Saved operations messages use an unsupported format. Keep the app installed and contact support.'
  );
}

async function mutateOutbox<T>(
  scope: OperationsOutboxScope,
  mutation: (outbox: OperationsOutbox) => T
): Promise<T> {
  let result!: T;
  const operation = writeQueue.then(async () => {
    const outbox = await readOutboxUnsafe(scope);
    result = mutation(outbox);
    await Storage.setItem(storageKey(scope), JSON.stringify(outbox));
  });
  writeQueue = operation.catch(() => undefined);
  await operation;
  return result;
}

export async function operationsOutboxSummary(scope: OperationsOutboxScope) {
  await writeQueue;
  const outbox = await readOutboxUnsafe(scope);
  const messages = Object.values(outbox.messages);
  return {
    pending: messages.filter((message) => message.status === 'queued').length,
    blocked: messages.filter((message) => message.status === 'blocked').length,
  };
}

export async function sendOperationsMessageDurably(
  scope: OperationsOutboxScope,
  input: Omit<
    QueuedOperationsMessage,
    'status' | 'attempts' | 'error' | 'createdAt' | 'updatedAt'
  >
): Promise<DurableMessageSendResult> {
  const now = new Date().toISOString();
  await mutateOutbox(scope, (outbox) => {
    outbox.messages[input.requestId] ??= {
      ...input,
      status: 'queued',
      attempts: 0,
      error: null,
      createdAt: now,
      updatedAt: now,
    };
  });
  const result = await flushOperationsOutbox(scope, input.requestId);
  return (
    result.completed.get(input.requestId) ?? {
      queued: true,
      requestId: input.requestId,
    }
  );
}

export async function synchronizeOperationsOutbox(
  scope: OperationsOutboxScope
) {
  return flushOperationsOutbox(scope);
}

async function flushOperationsOutbox(
  scope: OperationsOutboxScope,
  onlyRequestId?: string
) {
  const network = await Network.getNetworkStateAsync().catch(() => ({
    isConnected: true,
    isInternetReachable: true,
  }));
  const completed = new Map<string, DurableMessageSendResult>();
  if (
    network.isConnected === false ||
    network.isInternetReachable === false
  ) {
    return { completed };
  }

  await writeQueue;
  const snapshot = await readOutboxUnsafe(scope);
  const messages = Object.values(snapshot.messages)
    .filter(
      (message) =>
        message.status === 'queued' &&
        (!onlyRequestId || message.requestId === onlyRequestId)
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  for (const message of messages) {
    try {
      const response = await apiRequest(
        '/api/mobile/v1/operations/inbox',
        operationsMessageResponseSchema,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId: message.requestId,
            body: message.body,
            ...(message.driverId ? { driverId: message.driverId } : {}),
            ...(message.loadId ? { loadId: message.loadId } : {}),
          }),
        }
      );
      await mutateOutbox(scope, (outbox) => {
        delete outbox.messages[message.requestId];
      });
      completed.set(message.requestId, {
        queued: false,
        conversationId: response.conversationId,
        messageId: response.messageId,
        targetDriverId: response.targetDriverId,
        replayed: response.replayed,
      });
    } catch (cause) {
      const permanent =
        cause instanceof ApiRequestError &&
        cause.status >= 400 &&
        cause.status < 500 &&
        cause.status !== 408 &&
        cause.status !== 429;
      await mutateOutbox(scope, (outbox) => {
        const current = outbox.messages[message.requestId];
        if (!current) return;
        current.attempts += 1;
        current.status = permanent ? 'blocked' : 'queued';
        current.error =
          cause instanceof Error ? cause.message : 'Message delivery failed.';
        current.updatedAt = new Date().toISOString();
      });
      if (permanent && onlyRequestId) throw cause;
    }
  }
  return { completed };
}


/**
 * PURGE every queued operations message — DEMO cold start only.
 *
 * The sibling of `purgeDemoDriverOutbox` (`driver-outbox.ts`) and the other
 * three demo purges, for the same defect (C-48): demo fixture state resets on
 * every mount, this document is SQLite and does not, so a message queued in a
 * prior demo session sends itself into a conversation fixture that no longer
 * remembers it.
 *
 * Takes NO scope for the same reason `purgeDemoTripOutbox` does not: its one
 * caller runs inside `app-provider` before the demo context exists. It reads
 * the scope the provider binds during render and does nothing without one.
 *
 * `isDemo` gates it: UNREACHABLE for a real session no matter what a caller
 * passes — see `operations-outbox.test.ts`.
 */
export async function purgeDemoOperationsOutbox(isDemo: boolean): Promise<number> {
  if (!isDemo) return 0;
  const scope = currentActorScope();
  if (!scope) return 0;
  return mutateOutbox({ userId: scope.userId, orgId: scope.orgId }, (outbox) => {
    const purged = Object.keys(outbox.messages).length;
    outbox.messages = {};
    return purged;
  });
}
