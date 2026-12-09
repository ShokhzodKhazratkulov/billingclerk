/**
 * One phone, two drivers — and the document that used to be neither's.
 *
 * Split from `driver-outbox.test.ts` at the 600-line ceiling. These are the
 * scope assertions: who a durable document belongs to, what a second actor can
 * see, and what a device upgrading into the scope does with the one it already
 * has.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actorScopedKey, bindActorScope } from '@/lib/actor-scope';

const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);
const DRIVER_OUTBOX_KEY = actorScopedKey(
  'billingclerk.driver.outbox.v1',
  ACTOR_UNDER_TEST
);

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

const { enqueueContentIntent, enqueueWorkflowIntent, listDriverIntents } =
  await import('./driver-outbox');

function arrive(loadId = 'load-1') {
  return enqueueWorkflowIntent({
    loadId,
    payload: {
      command: 'arrive-pickup',
      vin: null,
      vehicleId: null,
      captureLocation: false,
      location: null,
    },
  });
}

function codReport(amountCents: number) {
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

beforeEach(() => {
  state.store.clear();
  bindActorScope(ACTOR_UNDER_TEST);
});

describe('one phone, two drivers', () => {
  it('two users on one device do not share a driver outbox', async () => {
    // THE DEFECT. This document used to be keyed `billingclerk.driver.outbox.v1`
    // with nothing else in the key, and sign-out did not drain it — so the next
    // driver to sign in on the same phone inherited the previous driver's
    // queued COD attestation and sent it under their own cookie.
    const first = await codReport(12_500);
    expect(await listDriverIntents()).toHaveLength(1);

    bindActorScope({ userId: 'second-driver', orgId: 'org-under-test' });
    expect(await listDriverIntents()).toEqual([]);

    const second = await arrive('load-9');
    expect(second.intent.id).not.toBe(first.id);

    // And the first driver's row is still THERE, not destroyed — they can sign
    // back in on this phone and sync it.
    bindActorScope(ACTOR_UNDER_TEST);
    const back = await listDriverIntents();
    expect(back).toHaveLength(1);
    expect(back[0].id).toBe(first.id);
  });

  it('refuses to open the document at all with nobody signed in', async () => {
    bindActorScope(null);
    await expect(listDriverIntents()).rejects.toThrow(
      'Saved driver commands cannot be opened without an authenticated organization scope.'
    );
    bindActorScope(ACTOR_UNDER_TEST);
  });

  it('MIGRATION: a pre-upgrade device hands its queue to the first actor, once', async () => {
    bindActorScope(null);
    // What a build before the per-actor scope wrote: one global document.
    state.store.set(
      'billingclerk.driver.outbox.v1',
      JSON.stringify({
        version: 1,
        intents: {
          legacy: {
            id: 'legacy',
            dedupeKey: 'load-1:arrive-pickup',
            loadId: 'load-1',
            kind: 'workflow',
            entityKey: null,
            payload: {
              kind: 'workflow',
              value: {
                command: 'arrive-pickup',
                vin: null,
                vehicleId: null,
                captureLocation: false,
                location: null,
              },
            },
            requestId: 'ios-workflow-legacy',
            status: 'queued',
            attempts: 0,
            createdAt: '2026-09-01T00:00:00.000Z',
            updatedAt: '2026-09-01T00:00:00.000Z',
          },
        },
      })
    );
    bindActorScope(ACTOR_UNDER_TEST);

    const adopted = await listDriverIntents();
    expect(adopted.map((intent) => intent.id)).toContain('legacy');
    // Deleted, so the NEXT actor cannot inherit it too — that would be the
    // original defect wearing a scope.
    expect(state.store.get('billingclerk.driver.outbox.v1')).toBeUndefined();
    expect(state.store.get(DRIVER_OUTBOX_KEY)).toContain('legacy');

    bindActorScope({ userId: 'second-driver', orgId: 'org-under-test' });
    expect(await listDriverIntents()).toEqual([]);
    bindActorScope(ACTOR_UNDER_TEST);
  });
});
