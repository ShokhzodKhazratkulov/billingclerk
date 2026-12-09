/**
 * The seam between the two durable queues — §18 item 16 and the cross-queue gate.
 *
 * Both store MODULES are real here — only their Expo dependencies are mocked —
 * because the whole subject of this module is a fact neither store can state on
 * its own, and a fake for either one would be a fake for the answer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actorScopedKey, bindActorScope } from '@/lib/actor-scope';

// The durable stores are per-actor (src/lib/actor-scope.ts). A suite that
// touches one has to say which signed-in actor it runs as, and address the
// document by the SCOPED key the store actually writes.
const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);
const OFFLINE_STORE_KEY = actorScopedKey('billingclerk.offline.store.v2', ACTOR_UNDER_TEST);
const DRIVER_OUTBOX_KEY = actorScopedKey('billingclerk.driver.outbox.v1', ACTOR_UNDER_TEST);

const state = vi.hoisted(() => ({ store: new Map<string, string>(), api: vi.fn() }));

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

vi.mock('expo-network', () => ({ getNetworkStateAsync: vi.fn(async () => ({ isConnected: true, isInternetReachable: true })) }));
vi.mock('expo-location', () => ({}));
vi.mock('@/lib/api', () => ({ apiRequest: (...args: unknown[]) => state.api(...args) }));
vi.mock('@/lib/finance', () => ({ reportCodCollected: vi.fn(), submitExpense: vi.fn() }));
vi.mock('@/lib/device-identity', () => ({ mobileDeviceMetadata: vi.fn(async () => ({ id: 'test-device', platform: 'ios', appVersion: '1.0' })), workflowRequestId: () => 'test-request' }));

vi.mock('expo-file-system', () => ({
  Paths: { document: { uri: 'file:///documents/' } },
  Directory: class {},
  File: class {},
}));

// The inspection store's QA hook reaches `@/lib/runtime-modes`, which reaches
// React Native's untranspiled Flow. Without this the suite reports "Expected
// 'from', got 'typeOf'" and collects ZERO tests — a green-looking file that
// asserts nothing (C-35). Same mock, same reason, as `session-capture.test.ts`.
vi.mock('@/lib/runtime-modes', () => ({
  mobileRuntimeModes: { cameraPreview: false, demoMode: false, phase5Qa: false },
}));

const { chainLandedConfirmations, readConfirmState } = await import(
  './driver-outbox-chain'
);
const { claimIntent, completeIntent, listDriverIntents, readDriverOutbox } =
  await import('./driver-outbox');

const INSPECTION_KEY = OFFLINE_STORE_KEY;

type ConfirmSeed = {
  loadId: string;
  phase: 'Pickup' | 'Delivery';
  status: string;
  stopAsserted?: boolean;
  supersededAt?: string | null;
};

/** Write an inspection store holding one `confirm-workflow` per seed. */
function seedInspectionStore(seeds: readonly ConfirmSeed[]) {
  const sessions: Record<string, unknown> = {};
  const commands: Record<string, unknown> = {};
  seeds.forEach((seed, index) => {
    const key = `${seed.loadId}:vehicle-${index}:${seed.phase}`;
    sessions[key] = {
      key,
      loadId: seed.loadId,
      vehicleId: `vehicle-${index}`,
      phase: seed.phase,
      token: 'token',
      inspectionId: null,
      signerName: null,
      odometer: null,
      conditions: [],
      comments: null,
      signatures: {},
      signatureLocation: null,
      evidence: [],
      damages: [],
      damageCount: 0,
      finishQueuedAt: '2026-08-16T10:00:00.000Z',
      signedAt: null,
      workflowConfirmedAt: null,
      completedAt: null,
      stopAssertedAt:
        seed.stopAsserted === false ? null : '2026-08-16T10:00:00.000Z',
      conditionNoDamageAt: null,
      feedback: { answer: null, notes: null, dismissedAt: null, submittedAt: null },
      updatedAt: '2026-08-16T10:00:00.000Z',
    };
    commands[`${key}:confirm-workflow:session`] = {
      id: `command-${index}`,
      sessionKey: key,
      kind: 'confirm-workflow',
      entityId: null,
      requestId: `ios-confirm-workflow-${index}`,
      status: seed.status,
      attempts: 0,
      nextAttemptAt: null,
      errorCode: null,
      error: null,
      blockedAuthenticationKey: null,
      reason: null,
      detail: null,
      refusalAttempts: 0,
      refusalResumedAt: null,
      supersededAt: seed.supersededAt ?? null,
      resultId: null,
      createdAt: '2026-08-16T10:00:00.000Z',
      updatedAt: '2026-08-16T10:00:00.000Z',
      completedAt: null,
    };
  });
  state.store.set(
    INSPECTION_KEY,
    JSON.stringify({
      version: 2,
      sessions,
      commands,
      migrations: ['stop-assertion-backfill-v1'],
    })
  );
}

beforeEach(() => {
  state.store.clear();
  state.api.mockReset();
  state.api.mockResolvedValue({ ok: true });
});

describe('the cross-queue gate', () => {
  it('names a load whose pickup confirmation is still unsent', async () => {
    seedInspectionStore([{ loadId: 'load-1', phase: 'Pickup', status: 'queued' }]);
    const { gates } = await readConfirmState();
    expect([...gates.pendingPickupConfirmLoadIds]).toEqual(['load-1']);
    expect([...gates.pendingDeliveryConfirmLoadIds]).toEqual([]);
  });

  it('separates the pickup and delivery gates', async () => {
    seedInspectionStore([
      { loadId: 'load-1', phase: 'Pickup', status: 'retryable' },
      { loadId: 'load-2', phase: 'Delivery', status: 'needs_attention' },
    ]);
    const { gates } = await readConfirmState();
    expect([...gates.pendingPickupConfirmLoadIds]).toEqual(['load-1']);
    expect([...gates.pendingDeliveryConfirmLoadIds]).toEqual(['load-2']);
  });

  /**
   * A blocked confirm will never be sent again without its own recovery, and
   * holding `start-transit` behind it would strand the load on this phone
   * forever. Releasing the gate does not release the LOAD — `workflow-server.ts`
   * re-runs the whole pickup evidence gate at `start-transit`.
   */
  it('does NOT hold the load behind a blocked confirmation', async () => {
    seedInspectionStore([{ loadId: 'load-1', phase: 'Pickup', status: 'blocked' }]);
    const { gates } = await readConfirmState();
    expect([...gates.pendingPickupConfirmLoadIds]).toEqual([]);
  });

  /**
   * A confirm the closeout gate is still withholding is not "about to be sent"
   * — nothing is eligible until the driver asserts the stop is closed, and that
   * may never happen. Counting it would hold `start-transit` behind a command
   * by design unreachable.
   */
  it('does NOT hold the load behind a confirm the closeout is withholding', async () => {
    seedInspectionStore([
      { loadId: 'load-1', phase: 'Pickup', status: 'queued', stopAsserted: false },
    ]);
    const { gates } = await readConfirmState();
    expect([...gates.pendingPickupConfirmLoadIds]).toEqual([]);
  });

  it('ignores a superseded confirmation entirely', async () => {
    seedInspectionStore([
      {
        loadId: 'load-1',
        phase: 'Pickup',
        status: 'queued',
        supersededAt: '2026-08-16T10:05:00.000Z',
      },
    ]);
    const { gates, landed } = await readConfirmState();
    expect([...gates.pendingPickupConfirmLoadIds]).toEqual([]);
    expect(landed).toEqual([]);
  });
});

describe('chaining a landed confirmation — item 16', () => {
  it('enqueues start-transit when the pickup confirmation lands', async () => {
    seedInspectionStore([{ loadId: 'load-1', phase: 'Pickup', status: 'done' }]);
    const { landed } = await readConfirmState();
    expect(landed).toEqual([{ loadId: 'load-1', phase: 'Pickup' }]);

    const enqueued = await chainLandedConfirmations(landed, () => 'PickupInspected', () => true);
    expect(enqueued).toBe(1);
    const intents = await listDriverIntents();
    expect(intents).toHaveLength(1);
    expect(intents[0].payload).toMatchObject({
      kind: 'workflow',
      value: { command: 'start-transit', captureLocation: false, location: null },
    });
    expect(intents[0].loadId).toBe('load-1');
    expect(intents[0].status).toBe('queued');
  });

  it('enqueues complete when the delivery confirmation lands', async () => {
    seedInspectionStore([{ loadId: 'load-1', phase: 'Delivery', status: 'done' }]);
    const { landed } = await readConfirmState();
    await chainLandedConfirmations(landed, () => 'DeliveryInspected', () => true);
    const intents = await listDriverIntents();
    expect(intents[0].payload).toMatchObject({ value: { command: 'complete' } });
  });

  it('fires while the loads payload is still one step behind', async () => {
    seedInspectionStore([{ loadId: 'load-1', phase: 'Pickup', status: 'done' }]);
    const { landed } = await readConfirmState();
    // The confirmation landed in THIS pass; the loads query has not refetched.
    expect(await chainLandedConfirmations(landed, () => 'VinVerified', () => true)).toBe(1);
  });

  it('fires with no observation at all', async () => {
    seedInspectionStore([{ loadId: 'load-1', phase: 'Pickup', status: 'done' }]);
    const { landed } = await readConfirmState();
    expect(await chainLandedConfirmations(landed, () => undefined, () => true)).toBe(1);
  });

  it('is VETOED once the observed state proves the follow-on applied', async () => {
    seedInspectionStore([{ loadId: 'load-1', phase: 'Pickup', status: 'done' }]);
    const { landed } = await readConfirmState();
    expect(await chainLandedConfirmations(landed, () => 'InTransit', () => true)).toBe(0);
    expect(await listDriverIntents()).toHaveLength(0);
  });

  /** Relaunch mid-chain must not double-enqueue. */
  it('is idempotent across repeated passes', async () => {
    seedInspectionStore([{ loadId: 'load-1', phase: 'Pickup', status: 'done' }]);
    const { landed } = await readConfirmState();
    expect(await chainLandedConfirmations(landed, () => 'PickupInspected', () => true)).toBe(1);
    expect(await chainLandedConfirmations(landed, () => 'PickupInspected', () => true)).toBe(0);
    expect(await chainLandedConfirmations(landed, () => 'PickupInspected', () => true)).toBe(0);
    expect(await listDriverIntents()).toHaveLength(1);
  });

  /**
   * A nine-car load has nine confirmations and only one of them advances the
   * load; the rest are refused or retired. The chain fires on whichever landed
   * and the dedupe makes the others free.
   */
  it('enqueues ONE command for a multi-vehicle stop', async () => {
    seedInspectionStore([
      { loadId: 'load-1', phase: 'Pickup', status: 'done' },
      { loadId: 'load-1', phase: 'Pickup', status: 'done' },
      { loadId: 'load-1', phase: 'Pickup', status: 'done' },
    ]);
    const { landed } = await readConfirmState();
    expect(landed).toHaveLength(1);
    await chainLandedConfirmations(landed, () => 'PickupInspected', () => true);
    expect(await listDriverIntents()).toHaveLength(1);
  });

  it('chains both legs of one load independently', async () => {
    seedInspectionStore([
      { loadId: 'load-1', phase: 'Pickup', status: 'done' },
      { loadId: 'load-1', phase: 'Delivery', status: 'done' },
    ]);
    const { landed } = await readConfirmState();
    expect(landed).toHaveLength(2);
    await chainLandedConfirmations(landed, () => undefined, () => true);
    const commands = (await listDriverIntents()).map((intent) =>
      intent.payload.kind === 'workflow' ? intent.payload.value.command : null
    );
    expect(commands.sort()).toEqual(['complete', 'start-transit']);
  });

  it('never chains into a cancelled load', async () => {
    seedInspectionStore([{ loadId: 'load-1', phase: 'Pickup', status: 'done' }]);
    const { landed } = await readConfirmState();
    expect(await chainLandedConfirmations(landed, () => 'Cancelled', () => true)).toBe(0);
  });

  it('does nothing when no confirmation has landed', async () => {
    seedInspectionStore([{ loadId: 'load-1', phase: 'Pickup', status: 'queued' }]);
    const { landed } = await readConfirmState();
    expect(await chainLandedConfirmations(landed, () => undefined, () => true)).toBe(0);
    expect(await listDriverIntents()).toHaveLength(0);
  });
});

/**
 * The 30-day re-mint, and both halves of its fix.
 *
 * The inspection store NEVER prunes a landed `confirm-workflow`, so the chain's
 * idempotence rested entirely on the `done` tombstone in the driver outbox. Age
 * alone used to collect that tombstone, after which the surviving confirm
 * rebuilt the command with a new id and a new requestId — once per prune cycle,
 * forever.
 */
describe('a tombstone aged past retention', () => {
  const STORAGE_KEY = DRIVER_OUTBOX_KEY;

  /** Land the chained command, then backdate its tombstone past retention. */
  async function ageTheTombstone() {
    seedInspectionStore([{ loadId: 'load-1', phase: 'Pickup', status: 'done' }]);
    const { landed } = await readConfirmState();
    await chainLandedConfirmations(landed, () => 'PickupInspected', () => true);
    const [intent] = await listDriverIntents();
    await claimIntent(intent.id);
    await completeIntent(intent.id);

    const outbox = await readDriverOutbox();
    outbox.intents[intent.id].completedAt = '2020-01-01T00:00:00.000Z';
    state.store.set(STORAGE_KEY, JSON.stringify(outbox));
    return { landed, intentId: intent.id };
  }

  it('is NOT collected while its landed confirmation still exists', async () => {
    const { landed } = await ageTheTombstone();
    await chainLandedConfirmations(landed, () => 'PickupInspected', () => true);
    const intents = await listDriverIntents();
    expect(intents).toHaveLength(1);
    expect(intents[0].status).toBe('done');
  });

  it('does NOT re-mint a new requestId across many prune cycles', async () => {
    const { landed, intentId } = await ageTheTombstone();
    const before = (await listDriverIntents())[0].requestId;
    for (let cycle = 0; cycle < 5; cycle += 1) {
      await chainLandedConfirmations(landed, () => 'PickupInspected', () => true);
    }
    const intents = await listDriverIntents();
    expect(intents).toHaveLength(1);
    expect(intents[0].id).toBe(intentId);
    expect(intents[0].requestId).toBe(before);
  });

  it('IS collected once nothing can rebuild it', async () => {
    await ageTheTombstone();
    // The confirmation is gone from the inspection store — a reinstall, or a
    // session discarded on completion — so nothing can re-create the command
    // and the row is free to go.
    seedInspectionStore([]);
    const { landed } = await readConfirmState();
    await chainLandedConfirmations(landed, () => 'PickupInspected', () => true);
    expect(await listDriverIntents()).toHaveLength(0);
  });

  /**
   * The panel's concrete case: a load cancelled after its pickup confirm
   * landed. Previously this produced a fresh `start-transit` every thirty days,
   * refused `invalid_state` with `actualState: 'Cancelled'`, promoted to
   * needs_attention, twenty-four backoff retries, then blocked residue.
   */
  it('never chains again for a load that was cancelled', async () => {
    const { landed } = await ageTheTombstone();
    await chainLandedConfirmations(landed, () => 'Cancelled', () => true);
    const intents = await listDriverIntents();
    expect(intents.filter((intent) => intent.status !== 'done')).toHaveLength(0);
  });

  it('never chains again for a load that left the payload', async () => {
    const { landed } = await ageTheTombstone();
    // Absent from the loads payload: `observedState` is undefined, which by
    // itself vetoes NOTHING. `loadIsActive` is the argument that does.
    await chainLandedConfirmations(landed, () => undefined, () => false);
    const intents = await listDriverIntents();
    expect(intents.filter((intent) => intent.status !== 'done')).toHaveLength(0);
  });

  it('prunes an unrelated settled row on the same pass', async () => {
    const { landed } = await ageTheTombstone();
    // A superseded COD amendment, which no confirmation can rebuild.
    const outbox = await readDriverOutbox();
    outbox.intents['stale'] = {
      ...outbox.intents[Object.keys(outbox.intents)[0]],
      id: 'stale',
      dedupeKey: 'load-1:cod-report:load',
      kind: 'cod-report',
      status: 'done',
      completedAt: '2020-01-01T00:00:00.000Z',
    };
    state.store.set(STORAGE_KEY, JSON.stringify(outbox));

    await chainLandedConfirmations(landed, () => 'PickupInspected', () => true);
    const ids = (await listDriverIntents()).map((intent) => intent.id);
    expect(ids).not.toContain('stale');
    expect(ids).toHaveLength(1);
  });
});

describe('an inactive load', () => {
  it('does not chain even on a freshly landed confirmation', async () => {
    seedInspectionStore([{ loadId: 'load-1', phase: 'Pickup', status: 'done' }]);
    const { landed } = await readConfirmState();
    expect(
      await chainLandedConfirmations(landed, () => undefined, () => false)
    ).toBe(0);
    expect(await listDriverIntents()).toHaveLength(0);
  });
});


describe('new automatic commands on the wire', () => {
  it.each(['Pickup', 'Delivery'] as const)('sends v2 capability for a newly chained %s command', async (phase) => {
    const { syncDriverOutbox } = await import('./driver-outbox-sync');
    const { sendWorkflowCommand } = await import('@/lib/workflow');
    const serverState = phase === 'Pickup' ? 'PickupInspected' : 'DeliveryInspected';
    await chainLandedConfirmations([{ loadId: 'load-1', phase }], () => serverState, () => true);
    const [intent] = await listDriverIntents();
    const result = await syncDriverOutbox({
      authenticationKey: 'session', isDemo: false,
      executeWorkflow: async (loadId, command, options) => { await sendWorkflowCommand(loadId, command, options); },
      gates: { pendingPickupConfirmLoadIds: new Set(), pendingDeliveryConfirmLoadIds: new Set() },
      observedState: () => serverState, observedVehicleId: () => null,
    });
    expect(result.completed).toBe(1);
    expect(state.api).toHaveBeenCalledTimes(1);
    const options = state.api.mock.calls[0]![2] as { body: string };
    expect(JSON.parse(options.body)).toMatchObject({ workflowCapability: 'driver-workflow-v2', requestId: intent!.requestId, command: phase === 'Pickup' ? 'start-transit' : 'complete' });
  });
});


it('never upgrades the body or identity of an already stored automatic command', async () => {
  const observation = [{ loadId: 'load-1', phase: 'Pickup' as const }];
  await chainLandedConfirmations(observation, () => 'PickupInspected', () => true);
  const outbox = await readDriverOutbox();
  const original = Object.values(outbox.intents)[0]!;
  if (original.payload.kind !== 'workflow') throw new Error('Expected a workflow command');
  delete original.payload.value.workflowCapability;
  original.status = 'retryable';
  original.attempts = 1;
  state.store.set(DRIVER_OUTBOX_KEY, JSON.stringify(outbox));
  await chainLandedConfirmations(observation, () => 'PickupInspected', () => true);
  const [preserved] = await listDriverIntents();
  expect(preserved?.requestId).toBe(original.requestId);
  expect(preserved?.payload).toEqual(original.payload);
});
