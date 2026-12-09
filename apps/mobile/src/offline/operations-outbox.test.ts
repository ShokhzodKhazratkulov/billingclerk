import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api-error';
import {
  operationsOutboxSummary,
  sendOperationsMessageDurably,
  synchronizeOperationsOutbox,
} from './operations-outbox';

/** The error Expo's `fetch` actually throws on a real device — `FetchError`,
 *  not `TypeError`. Mirrors `expo/src/winter/fetch/FetchErrors.ts`. A guard
 *  written against the wrong runtime error class is defect class C-14, and it
 *  is why the offline snapshot was written every launch and read back never. */
class ExpoFetchError extends Error {
  constructor(message: string) {
    super(`fetch failed: ${message}`);
    this.name = 'FetchError';
  }
}

const state = vi.hoisted(() => ({
  store: new Map<string, string>(),
  online: true,
  api: vi.fn(),
}));

vi.mock('expo-sqlite/kv-store', () => ({
  default: {
    getItem: vi.fn(async (key: string) => state.store.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      state.store.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      state.store.delete(key);
    }),
  },
}));

vi.mock('expo-network', () => ({
  getNetworkStateAsync: vi.fn(async () => ({
    isConnected: state.online,
    isInternetReachable: state.online,
  })),
}));

vi.mock('@/lib/api', () => ({
  apiRequest: (...args: unknown[]) => state.api(...args),
}));

const scope = { userId: 'user-1', orgId: 'org-1' };

function accepted() {
  return {
    conversationId: 'conversation-1',
    messageId: 'message-1',
    targetDriverId: 'driver-1',
    replayed: false,
  };
}

/** The request body the outbox actually put on the wire, for the Nth send. */
function sentBody(call = 0): Record<string, unknown> {
  const init = state.api.mock.calls[call]?.[2] as { body: string } | undefined;
  if (!init) throw new Error(`no network send recorded at call ${call}`);
  return JSON.parse(init.body) as Record<string, unknown>;
}

/** Every key the outbox has written, i.e. what actually survives a cold start. */
function storedKeys(): string[] {
  return [...state.store.keys()];
}

beforeEach(() => {
  state.store.clear();
  state.online = true;
  state.api.mockReset();
});

describe('queueing a message while offline', () => {
  it('persists the message and does not touch the network at all', async () => {
    state.online = false;

    const result = await sendOperationsMessageDurably(scope, {
      requestId: 'req-1',
      body: 'Truck is at the gate.',
      loadId: 'load-1',
    });

    expect(result).toEqual({ queued: true, requestId: 'req-1' });
    expect(state.api).not.toHaveBeenCalled();
    // Durability is the whole point: the message must be on disk, not in a
    // module-local array that a cold launch throws away.
    expect(storedKeys()).toHaveLength(1);
    expect(state.store.get(storedKeys()[0])).toContain('req-1');
    await expect(operationsOutboxSummary(scope)).resolves.toEqual({
      pending: 1,
      blocked: 0,
    });
  });

  it('replays the queued message on reconnect using the SAME request id', async () => {
    state.online = false;
    await sendOperationsMessageDurably(scope, {
      requestId: 'req-1',
      body: 'Truck is at the gate.',
      loadId: 'load-1',
    });
    expect(state.api).not.toHaveBeenCalled();

    state.online = true;
    state.api.mockResolvedValue(accepted());
    await synchronizeOperationsOutbox(scope);

    // Same identity on replay is what makes the server's idempotency key work.
    // A fresh id here would double-post the message the driver already sent.
    expect(state.api).toHaveBeenCalledTimes(1);
    expect(sentBody()).toMatchObject({
      requestId: 'req-1',
      body: 'Truck is at the gate.',
      loadId: 'load-1',
    });
    await expect(operationsOutboxSummary(scope)).resolves.toEqual({
      pending: 0,
      blocked: 0,
    });
  });

  it('replays in the order the driver queued them', async () => {
    state.online = false;
    await sendOperationsMessageDurably(scope, { requestId: 'req-1', body: 'first' });
    await sendOperationsMessageDurably(scope, { requestId: 'req-2', body: 'second' });

    state.online = true;
    state.api.mockResolvedValue(accepted());
    await synchronizeOperationsOutbox(scope);

    expect(state.api).toHaveBeenCalledTimes(2);
    expect(sentBody(0).body).toBe('first');
    expect(sentBody(1).body).toBe('second');
  });
});

describe('failures while the network is up', () => {
  it('keeps a message queued when the device fetch throws Expo FetchError', async () => {
    state.api.mockRejectedValue(new ExpoFetchError('network request failed'));

    const result = await sendOperationsMessageDurably(scope, {
      requestId: 'req-1',
      body: 'Truck is at the gate.',
    });

    expect(result).toEqual({ queued: true, requestId: 'req-1' });
    await expect(operationsOutboxSummary(scope)).resolves.toEqual({
      pending: 1,
      blocked: 0,
    });

    state.api.mockResolvedValue(accepted());
    await synchronizeOperationsOutbox(scope);
    expect(sentBody(1).requestId).toBe('req-1');
    await expect(operationsOutboxSummary(scope)).resolves.toEqual({
      pending: 0,
      blocked: 0,
    });
  });

  it('keeps a message queued on a 500 and retries it later', async () => {
    state.api.mockRejectedValue(new ApiRequestError(500, 'server error'));
    await sendOperationsMessageDurably(scope, { requestId: 'req-1', body: 'hi' });
    await expect(operationsOutboxSummary(scope)).resolves.toEqual({
      pending: 1,
      blocked: 0,
    });

    state.api.mockResolvedValue(accepted());
    await synchronizeOperationsOutbox(scope);
    await expect(operationsOutboxSummary(scope)).resolves.toEqual({
      pending: 0,
      blocked: 0,
    });
  });

  it('keeps 408 and 429 queued — they are transient, not the driver being wrong', async () => {
    state.api.mockRejectedValue(new ApiRequestError(429, 'slow down'));
    await sendOperationsMessageDurably(scope, { requestId: 'req-1', body: 'hi' });
    await expect(operationsOutboxSummary(scope)).resolves.toEqual({
      pending: 1,
      blocked: 0,
    });
  });

  it('blocks a message the server permanently rejected and stops retrying it', async () => {
    state.api.mockRejectedValue(new ApiRequestError(422, 'driver not on this load'));

    await expect(
      sendOperationsMessageDurably(scope, { requestId: 'req-1', body: 'hi' })
    ).rejects.toThrow('driver not on this load');

    await expect(operationsOutboxSummary(scope)).resolves.toEqual({
      pending: 0,
      blocked: 1,
    });

    // A blocked message must never silently reappear on the wire later.
    state.api.mockReset();
    state.api.mockResolvedValue(accepted());
    await synchronizeOperationsOutbox(scope);
    expect(state.api).not.toHaveBeenCalled();
  });
});

describe('scope isolation', () => {
  it('never leaks a queued message to another user or another org', async () => {
    state.online = false;
    await sendOperationsMessageDurably(scope, { requestId: 'req-1', body: 'hi' });

    await expect(
      operationsOutboxSummary({ userId: 'user-2', orgId: 'org-1' })
    ).resolves.toEqual({ pending: 0, blocked: 0 });
    await expect(
      operationsOutboxSummary({ userId: 'user-1', orgId: 'org-2' })
    ).resolves.toEqual({ pending: 0, blocked: 0 });
    await expect(operationsOutboxSummary(scope)).resolves.toEqual({
      pending: 1,
      blocked: 0,
    });
  });

  it('writes under a v2 key carrying both the org and the user', async () => {
    state.online = false;
    await sendOperationsMessageDurably(scope, { requestId: 'req-1', body: 'hi' });

    expect(storedKeys()[0]).toBe(
      'billingclerk.operations-outbox.v2:org-1:user-1'
    );
  });

  it('refuses to queue anything for a signed-out actor', async () => {
    await expect(
      sendOperationsMessageDurably(
        { userId: '', orgId: 'org-1' },
        { requestId: 'req-1', body: 'hi' }
      )
    ).rejects.toThrow('authenticated user and organization');
    expect(storedKeys()).toHaveLength(0);
  });
});

describe('unreadable storage', () => {
  it('refuses to silently drop messages it cannot parse', async () => {
    state.store.set(
      'billingclerk.operations-outbox.v2:org-1:user-1',
      '{ not json'
    );
    await expect(operationsOutboxSummary(scope)).rejects.toThrow(
      'unreadable'
    );
  });

  it('refuses an outbox written by a future version', async () => {
    state.store.set(
      'billingclerk.operations-outbox.v2:org-1:user-1',
      JSON.stringify({ version: 2, messages: {} })
    );
    await expect(operationsOutboxSummary(scope)).rejects.toThrow(
      'unsupported format'
    );
  });
});
