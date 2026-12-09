import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api-error';
import type { DriverWorkflowCommand } from '@billingclerk/shared/mobile/workflow-contract';
import { actorScopedKey, bindActorScope } from '@/lib/actor-scope';

// The durable stores are per-actor (src/lib/actor-scope.ts). A suite that
// touches one has to say which signed-in actor it runs as, and address the
// document by the SCOPED key the store actually writes.
const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);
const DRIVER_OUTBOX_KEY = actorScopedKey('billingclerk.driver.outbox.v1', ACTOR_UNDER_TEST);

const state = vi.hoisted(() => ({
  store: new Map<string, string>(),
  online: true,
  api: vi.fn(),
  cod: vi.fn(),
  expense: vi.fn(),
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
  apiRequestWithDeadline: (...args: unknown[]) => state.api(...args),
}));

vi.mock('@/lib/finance', () => ({
  reportCodCollected: (...args: unknown[]) => state.cod(...args),
  submitExpense: (...args: unknown[]) => state.expense(...args),
}));

const { syncDriverOutbox } = await import('./driver-outbox-sync');
const {
  enqueueContentIntent,
  enqueueWorkflowIntent,
  listDriverIntents,
  readDriverOutbox,
  resumeAuthenticationIntents,
} = await import('./driver-outbox');

interface Sent {
  loadId: string;
  command: DriverWorkflowCommand;
  options: Record<string, unknown> | undefined;
}

function harness(
  overrides: Partial<Parameters<typeof syncDriverOutbox>[0]> = {},
  behaviour: (sent: Sent) => void | Promise<void> = () => undefined
) {
  const sent: Sent[] = [];
  return {
    sent,
    options: {
      authenticationKey: 'session-1',
      isDemo: false,
      executeWorkflow: async (
        loadId: string,
        command: DriverWorkflowCommand,
        options?: Record<string, unknown>
      ) => {
        const record = { loadId, command, options };
        sent.push(record);
        await behaviour(record);
      },
      gates: {
        pendingPickupConfirmLoadIds: new Set<string>(),
        pendingDeliveryConfirmLoadIds: new Set<string>(),
      },
      observedState: () => undefined,
      observedVehicleId: () => null,
      ...overrides,
    } as Parameters<typeof syncDriverOutbox>[0],
  };
}

function workflow(command: DriverWorkflowCommand, loadId = 'load-1') {
  return enqueueWorkflowIntent({
    loadId,
    payload: {
      command,
      vin: command === 'validate-vin' ? '1HGCM82633A004352' : null,
      vehicleId: command === 'validate-vin' ? 'vehicle-1' : null,
      captureLocation: command.startsWith('arrive'),
      location: command.startsWith('arrive')
        ? { lat: 40.1, lng: -74.2, accuracy: 12 }
        : null,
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
  state.online = true;
  state.api.mockReset();
  state.cod.mockReset();
  state.expense.mockReset();
  state.api.mockResolvedValue({ ok: true });
  state.cod.mockResolvedValue({ ok: true });
  state.expense.mockResolvedValue({ ok: true });
});

describe('offline', () => {
  it('keeps the intent and sends nothing', async () => {
    state.online = false;
    await workflow('arrive-pickup');
    const { options, sent } = harness();
    const summary = await syncDriverOutbox(options);
    expect(summary.offline).toBe(true);
    expect(sent).toHaveLength(0);
    expect((await listDriverIntents())[0].status).toBe('queued');
  });

  it('drains the SAME intent, under the same requestId, once signal returns', async () => {
    state.online = false;
    const { intent } = await workflow('arrive-pickup');
    await syncDriverOutbox(harness().options);

    state.online = true;
    const { options, sent } = harness();
    await syncDriverOutbox(options);
    expect(sent).toHaveLength(1);
    expect(sent[0].options?.requestId).toBe(intent.requestId);
    expect((await listDriverIntents())[0].status).toBe('done');
  });
});

describe('what goes on the wire', () => {
  it('sends the coordinate captured at enqueue, and asks iOS for nothing', async () => {
    await workflow('arrive-pickup');
    const { options, sent } = harness();
    await syncDriverOutbox(options);
    expect(sent[0].options).toMatchObject({
      captureLocation: false,
      location: { lat: 40.1, lng: -74.2, accuracy: 12 },
    });
  });

  it('sends the VIN the driver typed, however long ago', async () => {
    await workflow('validate-vin');
    const { options, sent } = harness();
    await syncDriverOutbox(options);
    expect(sent[0].options).toMatchObject({
      vin: '1HGCM82633A004352',
      vehicleId: 'vehicle-1',
    });
  });
});

describe('the lost-response case', () => {
  const invalidState = (actualState: string) =>
    new ApiRequestError(409, 'Complete the step before continuing.', {
      reason: 'invalid_state',
      actualState,
      expectedState: 'Acknowledged',
    });

  it('settles an arrive whose target state the server already reports', async () => {
    await workflow('arrive-pickup');
    const { options, sent } = harness({}, () => {
      throw invalidState('PickupArrived');
    });
    await syncDriverOutbox(options);
    expect(sent).toHaveLength(1);
    expect((await listDriverIntents())[0].status).toBe('done');
  });

  it('refuses an arrive the server says is still BEHIND the target', async () => {
    await workflow('arrive-pickup');
    const { options } = harness({}, () => {
      throw invalidState('Assigned');
    });
    await syncDriverOutbox(options);
    const [intent] = await listDriverIntents();
    expect(intent.status).toBe('needs_attention');
    expect(intent.reason).toBe('invalid_state');
    expect(intent.nextAttemptAt).not.toBeNull();
  });

  it('settles validate-vin only when the SAME vehicle was validated', async () => {
    await workflow('validate-vin');
    const { options } = harness({ observedVehicleId: () => 'vehicle-1' }, () => {
      throw invalidState('VinVerified');
    });
    await syncDriverOutbox(options);
    expect((await listDriverIntents())[0].status).toBe('done');
  });

  it('refuses validate-vin when a DIFFERENT vehicle was validated', async () => {
    await workflow('validate-vin');
    const { options } = harness({ observedVehicleId: () => 'vehicle-9' }, () => {
      throw invalidState('VinVerified');
    });
    await syncDriverOutbox(options);
    expect((await listDriverIntents())[0].status).toBe('needs_attention');
  });

  it('never absorbs a refusal that names no state', async () => {
    await workflow('arrive-pickup');
    const { options } = harness({}, () => {
      throw new ApiRequestError(409, 'nope', { reason: 'invalid_state' });
    });
    await syncDriverOutbox(options);
    expect((await listDriverIntents())[0].status).toBe('needs_attention');
  });

  it('never absorbs a refusal that is not invalid_state', async () => {
    await workflow('complete');
    const { options } = harness({}, () => {
      throw new ApiRequestError(409, 'report COD first', { reason: 'cod_unresolved' });
    });
    await syncDriverOutbox(options);
    const [intent] = await listDriverIntents();
    expect(intent.status).toBe('needs_attention');
    expect(intent.reason).toBe('cod_unresolved');
  });
});

describe('sequencing on a real store', () => {
  it('drains a whole pickup in chain order in ONE pass', async () => {
    await workflow('validate-vin');
    await workflow('acknowledge');
    await workflow('arrive-pickup');
    const { options, sent } = harness();
    await syncDriverOutbox(options);
    expect(sent.map((entry) => entry.command)).toEqual([
      'acknowledge',
      'arrive-pickup',
      'validate-vin',
    ]);
  });

  it('stops the chain at the first failure and leaves the rest queued', async () => {
    await workflow('acknowledge');
    await workflow('arrive-pickup');
    const { options, sent } = harness({}, (record) => {
      if (record.command === 'acknowledge') throw new Error('network down');
    });
    await syncDriverOutbox(options);
    expect(sent.map((entry) => entry.command)).toEqual(['acknowledge']);
    const intents = await listDriverIntents();
    expect(intents.find((i) => i.dedupeKey.endsWith('arrive-pickup'))?.status).toBe(
      'queued'
    );
  });

  it('holds start-transit behind an unsent pickup confirmation', async () => {
    await workflow('start-transit');
    const { options, sent } = harness({
      gates: {
        pendingPickupConfirmLoadIds: new Set(['load-1']),
        pendingDeliveryConfirmLoadIds: new Set<string>(),
      },
    });
    await syncDriverOutbox(options);
    expect(sent).toHaveLength(0);
    expect((await listDriverIntents())[0].status).toBe('queued');
  });

  it('sends the COD report before the complete the server gates on it', async () => {
    await workflow('complete');
    await enqueueContentIntent({
      loadId: 'load-1',
      kind: 'cod-report',
      entityKey: null,
      payload: {
        kind: 'cod-report',
        value: {
          amountCents: 12_500,
          outcome: 'full',
          collectedOn: '2026-08-16',
          note: null,
          tripScope: null,
        },
      },
    });
    const { options, sent } = harness();
    await syncDriverOutbox(options);
    expect(state.cod).toHaveBeenCalledTimes(1);
    expect(sent.map((entry) => entry.command)).toEqual(['complete']);
    expect(state.cod.mock.invocationCallOrder[0]).toBeLessThan(1e9);
  });
});

describe('content reports', () => {
  it('sends a COD report with integer cents and the durable requestId', async () => {
    const tripScope = {
      tripId: 'trip-1',
      stopId: 'stop-delivery',
      movementId: 'movement-1',
    };
    const intent = await enqueueContentIntent({
      loadId: 'load-1',
      kind: 'cod-report',
      entityKey: null,
      payload: {
        kind: 'cod-report',
        value: {
          amountCents: 9_901,
          outcome: 'partial',
          collectedOn: '2026-08-16',
          note: 'short',
          tripScope,
        },
      },
    });
    await syncDriverOutbox(harness().options);
    expect(state.cod).toHaveBeenCalledWith({
      loadId: 'load-1',
      requestId: intent.requestId,
      amountCents: 9_901,
      outcome: 'partial',
      collectedOn: '2026-08-16',
      note: 'short',
      tripScope,
    });
  });

  it('sends an expense claim under its durable requestId', async () => {
    const intent = await enqueueContentIntent({
      loadId: 'load-1',
      kind: 'expense-claim',
      entityKey: null,
      payload: {
        kind: 'expense-claim',
        value: { category: 'fuel', amountCents: 4_200, incurredOn: '2026-08-16', note: null },
      },
    });
    await syncDriverOutbox(harness().options);
    expect(state.expense).toHaveBeenCalledWith({
      requestId: intent.requestId,
      category: 'fuel',
      amountCents: 4_200,
      incurredOn: '2026-08-16',
      loadId: 'load-1',
    });
  });

  it('sends a vehicle-missing report under its durable requestId', async () => {
    const intent = await enqueueContentIntent({
      loadId: 'load-1',
      kind: 'vehicle-missing',
      entityKey: 'vehicle-3',
      payload: {
        kind: 'vehicle-missing',
        value: { vehicleId: 'vehicle-3', summary: 'Not on the lot' },
      },
    });
    await syncDriverOutbox(harness().options);
    const body = JSON.parse(
      (state.api.mock.calls[0][2] as { body: string }).body
    ) as Record<string, unknown>;
    expect(body).toMatchObject({
      code: 'VehicleMissing',
      loadId: 'load-1',
      requestId: intent.requestId,
      vehicleId: 'vehicle-3',
    });
  });

  it('sends a delay report WITH a requestId, which the route had no way to dedupe on before', async () => {
    const intent = await enqueueContentIntent({
      loadId: 'load-1',
      kind: 'delay-report',
      entityKey: null,
      payload: { kind: 'delay-report', value: { reason: 'Traffic' } },
    });
    await syncDriverOutbox(harness().options);
    expect(state.api.mock.calls[0][0]).toBe('/api/tma/delay');
    const body = JSON.parse(
      (state.api.mock.calls[0][2] as { body: string }).body
    ) as Record<string, unknown>;
    expect(body).toEqual({
      loadId: 'load-1',
      reason: 'Traffic',
      requestId: intent.requestId,
    });
  });

  it('retries a report the network dropped, under the SAME key', async () => {
    const intent = await enqueueContentIntent({
      loadId: 'load-1',
      kind: 'cod-report',
      entityKey: null,
      payload: {
        kind: 'cod-report',
        value: {
          amountCents: 12_500,
          outcome: 'full',
          collectedOn: '2026-08-16',
          note: null,
          tripScope: null,
        },
      },
    });
    state.cod.mockRejectedValueOnce(new Error('fetch failed'));
    await syncDriverOutbox(harness().options);
    expect((await readDriverOutbox()).intents[intent.id].status).toBe('retryable');

    const outbox = await readDriverOutbox();
    outbox.intents[intent.id].nextAttemptAt = null;
    state.store.set(DRIVER_OUTBOX_KEY, JSON.stringify(outbox));
    await syncDriverOutbox(harness().options);
    expect(state.cod).toHaveBeenCalledTimes(2);
    expect(state.cod.mock.calls[1][0]).toMatchObject({ requestId: intent.requestId });
    expect((await readDriverOutbox()).intents[intent.id].status).toBe('done');
  });
});

describe('demo mode', () => {
  it('runs workflow intents through the injected executor, not the network', async () => {
    await workflow('arrive-pickup');
    const { options, sent } = harness({ isDemo: true });
    await syncDriverOutbox(options);
    expect(sent).toHaveLength(1);
    expect(state.api).not.toHaveBeenCalled();
  });

  it('settles content reports locally so the matrix can walk them to done', async () => {
    await enqueueContentIntent({
      loadId: 'load-1',
      kind: 'cod-report',
      entityKey: null,
      payload: {
        kind: 'cod-report',
        value: {
          amountCents: 12_500,
          outcome: 'full',
          collectedOn: '2026-08-16',
          note: null,
          tripScope: null,
        },
      },
    });
    await syncDriverOutbox(harness({ isDemo: true }).options);
    expect(state.cod).not.toHaveBeenCalled();
    expect((await listDriverIntents())[0].status).toBe('done');
  });
});

describe('authentication', () => {
  it('records which session a 401 blocked the intent under', async () => {
    await workflow('arrive-pickup');
    const { options } = harness({}, () => {
      throw new ApiRequestError(401, 'sign in');
    });
    await syncDriverOutbox(options);
    const [intent] = await listDriverIntents();
    expect(intent.status).toBe('blocked');
    expect(intent.blockedAuthenticationKey).toBe('session-1');
    // And WHO. Without this column the revival below cannot tell the driver who
    // took the 401 from the next person to pick up the phone.
    expect(intent.blockedUserId).toBe('user-under-test');
  });

  it('revives an intent blocked under a previous session when the same user signs in again', async () => {
    // THE DEFECT (F3). `blockedAuthenticationKey` was written by this file and
    // read by NOBODY on this queue: `nextEligibleIntent` never selects
    // `blocked`, `claimIntent` refuses it, and `clearDriverRefusalBackoff`
    // filters on `needs_attention`. One expired cookie killed a queued COD
    // attestation permanently — the driver signs back in, the app looks
    // healthy, and that money never reports.
    await codReport(12_500);
    state.cod.mockRejectedValueOnce(new ApiRequestError(401, 'sign in'));
    await syncDriverOutbox(harness().options);
    expect((await listDriverIntents())[0].status).toBe('blocked');

    expect(await resumeAuthenticationIntents('session-2')).toBe(1);
    const [revived] = await listDriverIntents();
    expect(revived.status).toBe('queued');
    expect(revived.nextAttemptAt).toBeNull();
    expect(revived.blockedAuthenticationKey).toBeNull();
    expect(revived.blockedUserId).toBeNull();

    // And it actually SENDS on the next pass, under the same requestId.
    state.cod.mockClear();
    await syncDriverOutbox(harness().options);
    expect(state.cod).toHaveBeenCalledTimes(1);
    expect((await listDriverIntents())[0].status).toBe('done');
  });

  it('does NOT revive under a different user', async () => {
    await codReport(12_500);
    state.cod.mockRejectedValueOnce(new ApiRequestError(401, 'sign in'));
    await syncDriverOutbox(harness().options);
    const [blocked] = await listDriverIntents();
    expect(blocked.status).toBe('blocked');

    // Re-stamp the row as the PREVIOUS driver's. This is the one path where a
    // row not belonging to the reader can be inside the reader's document: a
    // device upgrading into the per-actor scope adopts its old device-global
    // outbox under the first actor to sign in (see `actor-scope.ts`). Scoping
    // alone cannot refuse this row; the userId on it is what does.
    const document = JSON.parse(state.store.get(DRIVER_OUTBOX_KEY)!) as {
      intents: Record<string, { blockedUserId: string | null }>;
    };
    document.intents[blocked.id].blockedUserId = 'first-driver';
    state.store.set(DRIVER_OUTBOX_KEY, JSON.stringify(document));

    expect(await resumeAuthenticationIntents('session-2')).toBe(0);
    expect((await listDriverIntents())[0].status).toBe('blocked');
  });

  it('a second driver’s own queue never contained the row at all', async () => {
    // The primary guard, which is the store key rather than the predicate: the
    // previous driver's document is not the one this session opens.
    await codReport(12_500);
    state.cod.mockRejectedValueOnce(new ApiRequestError(401, 'sign in'));
    await syncDriverOutbox(harness().options);

    bindActorScope({ userId: 'second-driver', orgId: 'org-under-test' });
    expect(await listDriverIntents()).toEqual([]);
    expect(await resumeAuthenticationIntents('session-2')).toBe(0);

    bindActorScope(ACTOR_UNDER_TEST);
    expect((await listDriverIntents())[0].status).toBe('blocked');
  });
});

it('sends COP pickup authority and exact evidence fields from the durable intent', async () => {
  const value = { collectionStage: 'Pickup' as const, expectedDueCents: 12000, amountCents: 12000, outcome: 'full', paymentInstrument: 'cash' as const, paymentReference: 'Receipt-12', collectedAt: '2026-09-11T12:00:00Z', collectedOn: '2026-09-11', note: null, tripScope: { tripId: 'trip-1', stopId: 'pickup-1', movementId: 'movement-1' } };
  const intent = await enqueueContentIntent({ loadId: 'cop-load', kind: 'cod-report', entityKey: null, payload: { kind: 'cod-report', value } });
  await syncDriverOutbox(harness().options);
  const { note: _note, ...sentValue } = value;
  expect(state.cod).toHaveBeenCalledWith({ loadId: 'cop-load', requestId: intent.requestId, ...sentValue });
});
