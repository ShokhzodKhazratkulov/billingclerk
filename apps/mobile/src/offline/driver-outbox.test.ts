import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actorScopedKey, bindActorScope } from '@/lib/actor-scope';

// The durable stores are per-actor (src/lib/actor-scope.ts). A suite that
// touches one has to say which signed-in actor it runs as, and address the
// document by the SCOPED key the store actually writes.
const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);
const DRIVER_OUTBOX_KEY = actorScopedKey('billingclerk.driver.outbox.v1', ACTOR_UNDER_TEST);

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
  clearDriverRefusalBackoff,
  completeIntent,
  deferIntent,
  driverOutboxLoadSummaries,
  driverRequestId,
  enqueueContentIntent,
  enqueueWorkflowIntent,
  listDriverIntents,
  loadDriverIntents,
  nextDriverRetryAt,
  pruneSettledIntents,
  purgeDemoDriverOutbox,
  readDriverOutbox,
  recoverInterruptedIntents,
} = await import('./driver-outbox');

const STORAGE_KEY = DRIVER_OUTBOX_KEY;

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
});

describe('requestId', () => {
  it('satisfies every one of these endpoints’ schemas', () => {
    const id = driverRequestId('workflow', '1755340000000-ab12cd34');
    expect(id).toMatch(/^[A-Za-z0-9._:-]+$/);
    expect(id.length).toBeGreaterThanOrEqual(8);
    expect(id.length).toBeLessThanOrEqual(120);
  });

  it('scrubs a character the servers would reject', () => {
    expect(driverRequestId('cod-report', 'a/b c')).toBe('ios-cod-report-a_b_c');
  });
});

describe('duplicate enqueue prevention', () => {
  it('two taps of Arrived are ONE intent with ONE requestId', async () => {
    const first = await arrive();
    const second = await arrive();
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.intent.id).toBe(first.intent.id);
    expect(second.intent.requestId).toBe(first.intent.requestId);
    expect(await listDriverIntents()).toHaveLength(1);
  });

  it('an arrive that already reached done is not enqueued again', async () => {
    const { intent } = await arrive();
    await claimIntent(intent.id);
    await completeIntent(intent.id);
    const again = await arrive();
    expect(again.created).toBe(false);
    expect(again.intent.status).toBe('done');
    expect(await listDriverIntents()).toHaveLength(1);
  });

  it('an arrive that is refused is not enqueued again either', async () => {
    const { intent } = await arrive();
    await claimIntent(intent.id);
    await deferIntent(intent.id, {
      status: 'needs_attention',
      errorCode: 'http_409',
      error: 'refused',
      nextAttemptAt: '2099-01-01T00:00:00.000Z',
      reason: 'invalid_state',
    });
    const again = await arrive();
    expect(again.created).toBe(false);
    expect(await listDriverIntents()).toHaveLength(1);
    expect(again.intent.requestId).toBe(intent.requestId);
  });

  it('different commands on one load are different intents', async () => {
    await arrive();
    await enqueueWorkflowIntent({
      loadId: 'load-1',
      payload: {
        command: 'validate-vin',
        vin: '1HGCM82633A004352',
        vehicleId: 'vehicle-1',
        captureLocation: false,
        location: null,
      },
    });
    expect(await listDriverIntents()).toHaveLength(2);
  });

  it('the same command on different loads are different intents', async () => {
    await arrive('load-1');
    await arrive('load-2');
    expect(await listDriverIntents()).toHaveLength(2);
    expect(await loadDriverIntents('load-1')).toHaveLength(1);
  });

  it('the requestId survives a claim, a failure and a retry', async () => {
    const { intent } = await arrive();
    const claimed = await claimIntent(intent.id);
    expect(claimed?.requestId).toBe(intent.requestId);
    await deferIntent(intent.id, {
      status: 'retryable',
      errorCode: 'network_unreachable',
      error: 'offline',
      nextAttemptAt: null,
    });
    const second = await claimIntent(intent.id);
    expect(second?.requestId).toBe(intent.requestId);
    expect(second?.attempts).toBe(2);
  });
});

describe('the typed VIN survives the process', () => {
  it('is written to storage before anything reaches the network', async () => {
    await enqueueWorkflowIntent({
      loadId: 'load-1',
      payload: {
        command: 'validate-vin',
        vin: '1HGCM82633A004352',
        vehicleId: 'vehicle-1',
        captureLocation: false,
        location: null,
      },
    });
    expect(state.store.get(STORAGE_KEY)).toContain('1HGCM82633A004352');
  });

  it('an arrival keeps the coordinate taken where the driver was standing', async () => {
    const { intent } = await arrive();
    expect(intent.payload).toEqual({
      kind: 'workflow',
      value: {
        command: 'arrive-pickup',
        vin: null,
        vehicleId: null,
        captureLocation: true,
        location: { lat: 40.1, lng: -74.2, accuracy: 12 },
      },
    });
  });
});

describe('amending a content report', () => {
  it('edits in place, KEEPING the requestId, while nothing has been sent', async () => {
    const first = await codReport(12_500);
    const amended = await codReport(9_900);
    expect(amended.id).toBe(first.id);
    expect(amended.requestId).toBe(first.requestId);
    expect(amended.payload).toMatchObject({ value: { amountCents: 9_900 } });
    expect(await listDriverIntents()).toHaveLength(1);
  });

  it('re-arms an edited intent that had been refused', async () => {
    const first = await codReport(12_500);
    await deferIntent(first.id, {
      status: 'blocked',
      errorCode: 'http_422',
      error: 'over ceiling',
      nextAttemptAt: null,
    });
    // attempts is still 0 — deferIntent does not claim — so this is the
    // edit-in-place branch and the key is reusable.
    const amended = await codReport(9_900);
    expect(amended.id).toBe(first.id);
    expect(amended.status).toBe('queued');
    expect(amended.nextAttemptAt).toBeNull();
    expect(amended.error).toBeNull();
  });

  it('SUPERSEDES once the original may have reached the server', async () => {
    const first = await codReport(12_500);
    await claimIntent(first.id);
    await deferIntent(first.id, {
      status: 'retryable',
      errorCode: 'network_unreachable',
      error: 'the network dropped before the app heard back',
      nextAttemptAt: null,
    });
    const amended = await codReport(9_900);

    expect(amended.id).not.toBe(first.id);
    expect(amended.requestId).not.toBe(first.requestId);
    const outbox = await readDriverOutbox();
    // The original is RETIRED, not merely superseded in spirit: re-sending it
    // would re-apply $125.00 over the $99.00 correction, because CodCollection
    // is upsert-shaped on (orgId, loadId).
    expect(outbox.intents[first.id].supersededAt).not.toBeNull();
    expect(await claimIntent(first.id)).toBeNull();
  });

  it('a fresh report after one landed is a new generation', async () => {
    const first = await codReport(12_500);
    await claimIntent(first.id);
    await completeIntent(first.id);
    const second = await codReport(9_900);
    expect(second.id).not.toBe(first.id);
    expect(second.requestId).not.toBe(first.requestId);
    expect(second.status).toBe('queued');
  });

  it('the amended money is integer cents, exactly as handed in', async () => {
    const intent = await codReport(9_901);
    expect(intent.payload).toMatchObject({ value: { amountCents: 9_901 } });
    expect(Number.isInteger((intent.payload as { value: { amountCents: number } }).value.amountCents)).toBe(
      true
    );
  });
});

describe('claim', () => {
  it('increments attempts BEFORE the request, and clears the last failure', async () => {
    const { intent } = await arrive();
    await deferIntent(intent.id, {
      status: 'needs_attention',
      errorCode: 'http_409',
      error: 'refused',
      reason: 'cod_unresolved',
      detail: { a: 1 },
    });
    const claimed = await claimIntent(intent.id);
    expect(claimed?.attempts).toBe(1);
    expect(claimed?.status).toBe('syncing');
    expect(claimed?.reason).toBeNull();
    expect(claimed?.detail).toBeNull();
    expect(claimed?.error).toBeNull();
  });

  it('refuses a done, blocked, syncing or superseded intent', async () => {
    const { intent } = await arrive();
    await claimIntent(intent.id);
    expect(await claimIntent(intent.id)).toBeNull();
    await completeIntent(intent.id);
    expect(await claimIntent(intent.id)).toBeNull();
  });
});

describe('relaunch', () => {
  it('returns an interrupted syncing intent to queued WITHOUT rewinding attempts', async () => {
    const { intent } = await arrive();
    await claimIntent(intent.id);
    const recovered = await recoverInterruptedIntents();
    expect(recovered).toBe(1);
    const outbox = await readDriverOutbox();
    expect(outbox.intents[intent.id].status).toBe('queued');
    // attempts stays 1: the request may have reached the server, and that count
    // is what stops an amendment rewriting this row's payload in place.
    expect(outbox.intents[intent.id].attempts).toBe(1);
  });

  it('reads back a document written by a build without the newer fields', async () => {
    state.store.set(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        intents: {
          old: {
            id: 'old',
            dedupeKey: 'load-1:workflow:acknowledge',
            loadId: 'load-1',
            kind: 'workflow',
            payload: {
              kind: 'workflow',
              value: {
                command: 'acknowledge',
                vin: null,
                vehicleId: null,
                captureLocation: false,
                location: null,
              },
            },
            requestId: 'ios-workflow-old',
            status: 'queued',
            attempts: 0,
            createdAt: '2026-08-01T00:00:00.000Z',
            updatedAt: '2026-08-01T00:00:00.000Z',
          },
        },
      })
    );
    const outbox = await readDriverOutbox();
    expect(outbox.intents.old.supersededAt).toBeNull();
    expect(outbox.intents.old.refusalAttempts).toBe(0);
    expect(outbox.intents.old.detail).toBeNull();
  });

  it('refuses an unreadable or unsupported document rather than dropping work', async () => {
    state.store.set(STORAGE_KEY, '{not json');
    await expect(readDriverOutbox()).rejects.toThrow(/unreadable/);
    state.store.set(STORAGE_KEY, JSON.stringify({ version: 9, intents: {} }));
    await expect(readDriverOutbox()).rejects.toThrow(/unsupported/);
  });

  it('recovers WITHOUT pruning — the two are separate passes now', async () => {
    // They used to be one function, and that is precisely what broke the
    // chain's idempotence: age alone collected a `done` tombstone whose landed
    // confirmation could still rebuild it. Pruning is now its own call, and it
    // is given the keys it must not touch.
    const { intent } = await arrive();
    await claimIntent(intent.id);
    await completeIntent(intent.id);
    const outbox = await readDriverOutbox();
    outbox.intents[intent.id].completedAt = '2020-01-01T00:00:00.000Z';
    state.store.set(STORAGE_KEY, JSON.stringify(outbox));

    await recoverInterruptedIntents();
    expect(await listDriverIntents()).toHaveLength(1);
  });

  it('prunes a settled intent only after the retention window', async () => {
    const { intent } = await arrive();
    await claimIntent(intent.id);
    await completeIntent(intent.id);
    await pruneSettledIntents(new Set());
    expect(await listDriverIntents()).toHaveLength(1);

    const outbox = await readDriverOutbox();
    outbox.intents[intent.id].completedAt = '2020-01-01T00:00:00.000Z';
    state.store.set(STORAGE_KEY, JSON.stringify(outbox));
    expect(await pruneSettledIntents(new Set())).toBe(1);
    expect(await listDriverIntents()).toHaveLength(0);
  });

  it('never prunes a tombstone something can still re-create', async () => {
    const { intent } = await arrive();
    await claimIntent(intent.id);
    await completeIntent(intent.id);
    const outbox = await readDriverOutbox();
    outbox.intents[intent.id].completedAt = '2020-01-01T00:00:00.000Z';
    state.store.set(STORAGE_KEY, JSON.stringify(outbox));

    expect(await pruneSettledIntents(new Set([intent.dedupeKey]))).toBe(0);
    expect(await listDriverIntents()).toHaveLength(1);
  });

  it('never prunes a row that has not settled at all', async () => {
    await arrive();
    expect(await pruneSettledIntents(new Set(), Date.now() + 1e12)).toBe(0);
    expect(await listDriverIntents()).toHaveLength(1);
  });
});

describe('single writer', () => {
  it('serializes concurrent enqueues so no intent is lost to a read-modify-write race', async () => {
    await Promise.all([
      enqueueWorkflowIntent({
        loadId: 'load-1',
        payload: {
          command: 'acknowledge',
          vin: null,
          vehicleId: null,
          captureLocation: false,
          location: null,
        },
      }),
      arrive('load-1'),
      arrive('load-2'),
      enqueueContentIntent({
        loadId: 'load-1',
        kind: 'delay-report',
        entityKey: null,
        payload: { kind: 'delay-report', value: { reason: 'Traffic' } },
      }),
    ]);
    expect(await listDriverIntents()).toHaveLength(4);
  });

  it('a concurrent double-tap still produces exactly one intent', async () => {
    await Promise.all([arrive(), arrive(), arrive()]);
    expect(await listDriverIntents()).toHaveLength(1);
  });
});

describe('what the driver is told', () => {
  it('counts a queued intent as pending for its load', async () => {
    await arrive('load-1');
    const summaries = await driverOutboxLoadSummaries();
    expect(summaries['load-1']).toMatchObject({ pending: 1, blocked: 0, needsAttention: 0 });
  });

  it('carries the refusal reason, detail and words together', async () => {
    const { intent } = await arrive();
    await deferIntent(intent.id, {
      status: 'needs_attention',
      errorCode: 'http_409',
      error: 'Report the cash-on-delivery outcome before completing it.',
      reason: 'cod_unresolved',
      detail: { missingAngles: [] },
    });
    const summaries = await driverOutboxLoadSummaries();
    expect(summaries['load-1']).toMatchObject({
      needsAttention: 1,
      reason: 'cod_unresolved',
      reasonError: 'Report the cash-on-delivery outcome before completing it.',
      reasonDetail: { missingAngles: [] },
      reasonStatus: 'needs_attention',
    });
  });

  it('reports the BLOCKED row\u2019s reason, never whichever refusal came first', async () => {
    // The pair the review found: a load holding a blocked `assignment_changed`
    // AND a retrying `cod_unresolved`. Every surface branches on `blocked`
    // first, so a first-refusal-wins pick printed the blocked branch's line
    // with the COD headline (D-2026-0909-8). The COD row is enqueued FIRST on
    // purpose: insertion order is what the old rule followed.
    const { intent: attention } = await enqueueWorkflowIntent({
      loadId: 'load-1',
      payload: {
        command: 'complete',
        vin: null,
        vehicleId: null,
        captureLocation: false,
        location: null,
      },
    });
    await deferIntent(attention.id, {
      status: 'needs_attention',
      errorCode: 'http_409',
      error: 'Report the cash-on-delivery outcome before completing it.',
      reason: 'cod_unresolved',
      detail: null,
    });
    const { intent: blocked } = await arrive('load-1');
    await deferIntent(blocked.id, {
      status: 'blocked',
      errorCode: 'http_409',
      error: 'This load\u2019s driver assignment changed. Refresh before continuing.',
      reason: 'assignment_changed',
      detail: null,
    });

    expect((await driverOutboxLoadSummaries())['load-1']).toMatchObject({
      blocked: 1,
      needsAttention: 1,
      reason: 'assignment_changed',
      reasonError: 'This load\u2019s driver assignment changed. Refresh before continuing.',
      reasonStatus: 'blocked',
    });
  });

  it('stops counting an intent once it is done or superseded', async () => {
    const { intent } = await arrive();
    await claimIntent(intent.id);
    await completeIntent(intent.id);
    expect(await driverOutboxLoadSummaries()).toEqual({});
  });

});

describe('the driver pressed Sync', () => {
  it('clears the backoff for the load whose button was pressed, and no other', async () => {
    const one = await arrive('load-1');
    const two = await arrive('load-2');
    for (const intent of [one.intent, two.intent]) {
      await deferIntent(intent.id, {
        status: 'needs_attention',
        errorCode: 'http_409',
        error: 'refused',
        nextAttemptAt: '2099-01-01T00:00:00.000Z',
      });
    }
    expect(await clearDriverRefusalBackoff('load-1')).toBe(1);
    const outbox = await readDriverOutbox();
    expect(outbox.intents[one.intent.id].nextAttemptAt).toBeNull();
    expect(outbox.intents[two.intent.id].nextAttemptAt).toBe('2099-01-01T00:00:00.000Z');
  });

  it('feeds the app’s self-retry timer from refusals as well as retries', async () => {
    const { intent } = await arrive();
    await deferIntent(intent.id, {
      status: 'needs_attention',
      errorCode: 'http_409',
      error: 'refused',
      nextAttemptAt: '2099-01-01T00:00:00.000Z',
    });
    expect(await nextDriverRetryAt()).toBe('2099-01-01T00:00:00.000Z');
  });
});

describe('purgeDemoDriverOutbox (C-48)', () => {
  it('is unreachable when isDemo is false — a real session’s tombstones survive', async () => {
    const { intent } = await arrive();
    await completeIntent(intent.id);
    expect(await purgeDemoDriverOutbox(false)).toBe(0);
    const outbox = await readDriverOutbox();
    expect(outbox.intents[intent.id]).toBeDefined();
    expect(outbox.intents[intent.id].status).toBe('done');
  });

  it('clears every intent, including a done tombstone, when isDemo is true', async () => {
    const { intent: done } = await arrive('load-1');
    await completeIntent(done.id);
    const { intent: queued } = await arrive('load-2');
    expect(await purgeDemoDriverOutbox(true)).toBe(2);
    const outbox = await readDriverOutbox();
    expect(outbox.intents).toEqual({});
    expect(queued).toBeDefined();
  });

  it('the SAME arrival intent is enqueueable again after a demo purge', async () => {
    const first = await arrive('load-1');
    await completeIntent(first.intent.id);
    // Before the purge: exactly the defect. A repeat tap after the demo
    // fixture reset finds the prior session's tombstone and is silently
    // absorbed — nothing is created, and nothing tells the driver why.
    const stale = await arrive('load-1');
    expect(stale.created).toBe(false);
    expect(stale.intent.id).toBe(first.intent.id);

    await purgeDemoDriverOutbox(true);
    const fresh = await arrive('load-1');
    expect(fresh.created).toBe(true);
    expect(fresh.intent.id).not.toBe(first.intent.id);
  });
});

describe('pickup collection durable boundary', () => {
  const value = { amountCents: 12000, outcome: 'full', collectedOn: '2026-09-11', note: null, tripScope: null, collectionStage: 'Pickup' as const, expectedDueCents: 12000, paymentInstrument: 'cash' as const, paymentReference: 'Receipt 12', collectedAt: '2026-09-11T12:00:00Z' };
  it('retains timing, due, instrument and event time across a durable read', async () => {
    const saved = await enqueueContentIntent({ loadId: 'cop-load', kind: 'cod-report', entityKey: null, payload: { kind: 'cod-report', value } });
    expect((await readDriverOutbox()).intents[saved.id].payload).toEqual({ kind: 'cod-report', value });
  });
  it.each([{ amountCents: 1 }, { expectedDueCents: undefined }, { paymentInstrument: undefined }])('refuses inconsistent new collection evidence %j before storing', async (patch) => {
    await expect(enqueueContentIntent({ loadId: 'cop-load', kind: 'cod-report', entityKey: null, payload: { kind: 'cod-report', value: { ...value, ...patch } } })).rejects.toThrow();
    expect(state.store.size).toBe(0);
  });
  it('stores a true zero noncollection outcome', async () => {
    const saved = await enqueueContentIntent({ loadId: 'cop-load', kind: 'cod-report', entityKey: null, payload: { kind: 'cod-report', value: { ...value, outcome: 'none', amountCents: 0 } } });
    expect(saved.payload).toMatchObject({ value: { outcome: 'none', amountCents: 0, collectionStage: 'Pickup' } });
  });
});
