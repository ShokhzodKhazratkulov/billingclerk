/**
 * The durable money boundary and the refused-command re-arm.
 *
 * Split out of `driver-outbox.test.ts` when it crossed the 600-line ceiling.
 * A SPLIT, not a bump — these two are about what the outbox REFUSES to write
 * and what it lets the driver retry, which reads as its own subject.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindActorScope } from '@/lib/actor-scope';

// The durable stores are per-actor (src/lib/actor-scope.ts). A suite that
// touches one has to say which signed-in actor it runs as, and address the
// document by the SCOPED key the store actually writes.
const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);

const state = vi.hoisted(() => ({ store: new Map<string, string>() }));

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

const {
  claimIntent,
  completeIntent,
  deferIntent,
  enqueueContentIntent,
  enqueueWorkflowIntent,
  listDriverIntents,
} = await import('./driver-outbox');

function arrive(loadId = 'load-1') {
  return enqueueWorkflowIntent({
    loadId,
    payload: {
      command: 'arrive-pickup',
      vin: null,
      vehicleId: null,
      captureLocation: true,
      location: { lat: 40.1, lng: -74.2, accuracy: 12 },
    },
  });
}

beforeEach(() => {
  state.store.clear();
});

describe('the money boundary (C-5)', () => {
  async function cod(amountCents: number) {
    return enqueueContentIntent({
      loadId: 'load-1',
      kind: 'cod-report',
      entityKey: null,
      payload: {
        kind: 'cod-report',
        value: {
          amountCents,
          outcome: 'full',
          collectedOn: '2026-08-16',
          note: null,
          tripScope: null,
        },
      },
    });
  }

  async function expense(amountCents: number) {
    return enqueueContentIntent({
      loadId: 'load-1',
      kind: 'expense-claim',
      entityKey: 'filing-1',
      payload: {
        kind: 'expense-claim',
        value: { category: 'fuel', amountCents, incurredOn: '2026-08-16', note: null },
      },
    });
  }

  it('THROWS on fractional COD cents rather than coercing', async () => {
    await expect(cod(150.5)).rejects.toThrow(/whole number of cents/);
    expect(await listDriverIntents()).toHaveLength(0);
  });

  it('THROWS on negative COD cents', async () => {
    await expect(cod(-1)).rejects.toThrow(/whole number of cents/);
    expect(await listDriverIntents()).toHaveLength(0);
  });

  it('THROWS on NaN rather than writing a zero', async () => {
    // The value `|| 0` would have produced. Zero IS a legal COD amount —
    // "collected nothing" is a real outcome — so coercing here would durably
    // record the driver attesting to something they never said.
    await expect(cod(Number.NaN)).rejects.toThrow(/whole number of cents/);
    expect(await listDriverIntents()).toHaveLength(0);
  });

  it('ACCEPTS a zero COD amount, which is a real reportable outcome', async () => {
    const intent = await cod(0);
    expect(intent.payload).toMatchObject({ value: { amountCents: 0 } });
  });

  it('THROWS on a zero or fractional expense claim', async () => {
    await expect(expense(0)).rejects.toThrow(/above zero/);
    await expect(expense(-500)).rejects.toThrow(/above zero/);
    await expect(expense(42.75)).rejects.toThrow(/above zero/);
    expect(await listDriverIntents()).toHaveLength(0);
  });

  it('rejects BEFORE the store is opened, leaving the queue untouched', async () => {
    await arrive();
    await expect(cod(1.5)).rejects.toThrow();
    const intents = await listDriverIntents();
    expect(intents).toHaveLength(1);
    expect(intents[0].kind).toBe('workflow');
  });

  it('leaves a non-money report alone', async () => {
    const intent = await enqueueContentIntent({
      loadId: 'load-1',
      kind: 'delay-report',
      entityKey: null,
      payload: { kind: 'delay-report', value: { reason: 'Traffic' } },
    });
    expect(intent.status).toBe('queued');
  });
});

describe('pressing a refused command\u2019s own button', () => {
  /**
   * Without this the control is DRAWN AND INERT: `ensureIntent` finds the
   * existing intent, declines to create a second, and returns — so the driver
   * presses the only button they are offered and nothing happens at all. That
   * is the dead end the whole slice exists to remove, reintroduced one layer
   * down.
   */
  it('re-arms a refused intent instead of doing nothing', async () => {
    const { intent } = await arrive();
    await claimIntent(intent.id);
    await deferIntent(intent.id, {
      status: 'needs_attention',
      errorCode: 'http_409',
      error: 'refused',
      nextAttemptAt: '2099-01-01T00:00:00.000Z',
      reason: 'invalid_state',
      refusalAttempts: 3,
    });

    const again = await arrive();
    expect(again.created).toBe(false);
    expect(again.intent.status).toBe('queued');
    expect(again.intent.nextAttemptAt).toBeNull();
    expect(again.intent.error).toBeNull();
    expect(again.intent.reason).toBeNull();
  });

  it('re-arms a BLOCKED intent too — that is the driver\u2019s only way back', async () => {
    const { intent } = await arrive();
    await claimIntent(intent.id);
    await deferIntent(intent.id, {
      status: 'blocked',
      errorCode: 'http_403',
      error: 'permission denied',
      nextAttemptAt: null,
    });
    expect((await arrive()).intent.status).toBe('queued');
  });

  it('keeps the requestId, the attempts and the refusal budget', async () => {
    const { intent } = await arrive();
    await claimIntent(intent.id);
    await deferIntent(intent.id, {
      status: 'needs_attention',
      errorCode: 'http_409',
      error: 'refused',
      nextAttemptAt: '2099-01-01T00:00:00.000Z',
      refusalAttempts: 7,
    });
    const again = await arrive();
    // The key is unchanged, so the server still recognises the replay; the
    // budget is unchanged, so a driver mashing the button cannot buy an
    // unbounded retry curve out of a refusal that never clears.
    expect(again.intent.requestId).toBe(intent.requestId);
    expect(again.intent.attempts).toBe(1);
    expect(again.intent.refusalAttempts).toBe(7);
  });

  it('does NOT disturb an intent that is on the wire right now', async () => {
    const { intent } = await arrive();
    await claimIntent(intent.id);
    const again = await arrive();
    expect(again.intent.status).toBe('syncing');
    expect(again.intent.attempts).toBe(1);
  });

  it('does NOT revive a command that already succeeded', async () => {
    const { intent } = await arrive();
    await claimIntent(intent.id);
    await completeIntent(intent.id);
    expect((await arrive()).intent.status).toBe('done');
  });
});


describe('explicit upgrade after a definitive legacy refusal', () => {
  it('preserves the old body and mints a current-capability generation on a new tap', async () => {
    const { intent } = await arrive();
    await claimIntent(intent.id);
    await deferIntent(intent.id, { status: 'blocked', errorCode: 'http_409',
      error: 'Update required', reason: 'update_required', nextAttemptAt: null });
    if (intent.payload.kind !== 'workflow') throw Error('fixture is not workflow');
    const next = await enqueueWorkflowIntent({ loadId: 'load-1',
      payload: { ...intent.payload.value, workflowCapability: 'driver-workflow-v2' } });
    expect(next.created).toBe(true);
    expect(next.intent.requestId).not.toBe(intent.requestId);
    const old = (await listDriverIntents()).find(row => row.id === intent.id);
    expect(old?.supersededAt).not.toBeNull();
    expect(old?.payload).toEqual(intent.payload);
    expect(next.intent.payload).toMatchObject({ value: { workflowCapability: 'driver-workflow-v2' } });
  });

  it('keeps ambiguous in-flight and retryable legacy requests unchanged', async () => {
    const { intent } = await arrive();
    await claimIntent(intent.id);
    if (intent.payload.kind !== 'workflow') throw Error('fixture is not workflow');
    const input = { loadId: 'load-1', payload: { ...intent.payload.value, workflowCapability: 'driver-workflow-v2' as const } };
    expect((await enqueueWorkflowIntent(input)).intent.payload).toEqual(intent.payload);
    await deferIntent(intent.id, { status: 'retryable', errorCode: 'network', error: 'Connection lost', nextAttemptAt: null });
    const retry = await enqueueWorkflowIntent(input);
    expect(retry.created).toBe(false);
    expect(retry.intent.requestId).toBe(intent.requestId);
    expect(retry.intent.payload).toEqual(intent.payload);
  });
});
