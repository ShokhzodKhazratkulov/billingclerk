import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api-error';
import { tripFixture } from '../../test/trip-work-fixture';
import { tripIntentMayBeReviewed } from './trip-outbox-contract';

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
  apiRequestWithDeadline: (...args: unknown[]) => state.api(...args),
}));

const {
  enqueueTripExecution,
  listTripIntents,
  resumeAuthenticationTripIntents,
  reviewBlockedTripExecution,
} = await import('./trip-outbox');
const { mutateTripOutbox } = await import('./trip-outbox-store');
const { syncTripOutbox } = await import('./trip-outbox-sync');

const scope = { orgId: 'org-1', userId: 'user-1' };
const gates = {
  pendingInspectionMovementKeys: new Set<string>(),
  pendingCodLoadIds: new Set<string>(),
};

function enqueueDelivery() {
  return enqueueTripExecution(scope, {
    tripId: 'trip-1',
    loadId: 'load-1',
    movementId: 'movement-1',
    command: 'deliver_movement',
    snapshotVersion: 4,
    deviceId: 'device-1',
    clientTimestamp: '2026-08-23T12:00:00.000Z',
    captureLocation: false,
    location: null,
  });
}

function receipt() {
  return {
    tripId: 'trip-1',
    tripNumber: 'TRIP-1001',
    status: 'AllDelivered',
    version: 5,
    effect: 'all_delivered',
    subjectId: 'movement-1',
  } as const;
}

beforeEach(() => {
  state.store.clear();
  state.online = true;
  state.api.mockReset();
  state.api.mockResolvedValue(receipt());
});

describe('Trip outbox replay', () => {
  it('keeps the durable action untouched while offline', async () => {
    state.online = false;
    await enqueueDelivery();
    const summary = await syncTripOutbox({ scope, authenticationKey: 'session-1', gates });
    expect(summary.offline).toBe(true);
    expect(state.api).not.toHaveBeenCalled();
    expect((await listTripIntents(scope))[0].status).toBe('queued');
  });

  it('posts the exact CAS command and settles only a matching receipt', async () => {
    const { intent } = await enqueueDelivery();
    const summary = await syncTripOutbox({ scope, authenticationKey: 'session-1', gates });
    expect(summary.completed).toBe(1);
    expect(state.api).toHaveBeenCalledTimes(1);
    const [url, , options] = state.api.mock.calls[0];
    expect(url).toBe('/api/trips/trip-1/execute');
    expect(JSON.parse((options as RequestInit).body as string)).toEqual({
      command: 'deliver_movement',
      workflowCapability: 'driver-workflow-v2',
      requestId: intent.requestId,
      expectedVersion: 4,
      deviceId: 'device-1',
      clientTimestamp: '2026-08-23T12:00:00.000Z',
      movementId: 'movement-1',
    });
    expect((await listTripIntents(scope))[0]).toMatchObject({
      status: 'done',
      receipt: receipt(),
    });
  });

  it.each([
    {
      label: "another command's effect",
      response: { ...receipt(), status: 'InProgress', effect: 'stop_departed' },
    },
    {
      label: 'an impossible effect/status pair',
      response: {
        ...receipt(),
        status: 'AllDelivered',
        effect: 'movement_delivered',
      },
    },
  ])('blocks $label instead of projecting it as done', async ({ response }) => {
    await enqueueDelivery();
    state.api.mockResolvedValue(response);
    await syncTripOutbox({ scope, authenticationKey: 'session-1', gates });

    expect((await listTripIntents(scope))[0]).toMatchObject({
      status: 'blocked',
      errorCode: 'invalid_trip_receipt',
      reason: 'invalid_trip_receipt',
      receipt: null,
    });
  });

  it('does not send delivery until both evidence queues clear', async () => {
    await enqueueDelivery();
    await syncTripOutbox({
      scope,
      authenticationKey: 'session-1',
      gates: {
        pendingInspectionMovementKeys: new Set([
          'trip-1:movement-1:Delivery',
        ]),
        pendingCodLoadIds: new Set(['load-1']),
      },
    });
    expect(state.api).not.toHaveBeenCalled();
    expect((await listTripIntents(scope))[0].status).toBe('queued');
  });

  it('keeps one request id after a lost response and replay', async () => {
    const { intent } = await enqueueDelivery();
    state.api.mockRejectedValueOnce(new Error('network dropped'));
    await syncTripOutbox({ scope, authenticationKey: 'session-1', gates });
    const [failed] = await listTripIntents(scope);
    expect(failed.status).toBe('retryable');
    expect(failed.requestId).toBe(intent.requestId);

    // Make the durable retry due without replacing the intent or its key.
    const storedKey = [...state.store.keys()][0];
    const stored = JSON.parse(state.store.get(storedKey) ?? '{}') as {
      intents: Record<string, { nextAttemptAt: string | null }>;
    };
    stored.intents[intent.id].nextAttemptAt = null;
    state.store.set(storedKey, JSON.stringify(stored));
    state.api.mockResolvedValue(receipt());
    await syncTripOutbox({ scope, authenticationKey: 'session-1', gates });

    expect(state.api).toHaveBeenCalledTimes(2);
    const requestIds = state.api.mock.calls.map((call) =>
      JSON.parse((call[2] as RequestInit).body as string).requestId
    );
    expect(requestIds).toEqual([intent.requestId, intent.requestId]);
    expect((await listTripIntents(scope))[0].status).toBe('done');
  });

  it('replaces a definitively refused old capability only after reviewing fresh work', async () => {
    const { intent } = await enqueueDelivery();
    await mutateTripOutbox(scope, outbox => { delete outbox.intents[intent.id].workflowCapability; });
    const responseBody = {
      code: 'trip_custody_blocked',
      error: 'Update Haulspan to use this load’s inspection and collection workflow.',
      details: { reason: 'update_required' },
    };
    const refusal = new ApiRequestError(409, responseBody.error, responseBody);
    expect(refusal.reason).toBe('trip_custody_blocked');
    state.api.mockRejectedValueOnce(refusal);
    await syncTripOutbox({ scope, authenticationKey: 'session-1', gates });
    const [blocked] = await listTripIntents(scope);
    expect(blocked).toMatchObject({ status: 'blocked', reason: 'update_required', nextAttemptAt: null, detail: responseBody });
    expect(tripIntentMayBeReviewed(blocked)).toBe(true);
    expect(JSON.parse(state.api.mock.calls[0][2].body)).not.toHaveProperty('workflowCapability');

    await syncTripOutbox({ scope, authenticationKey: 'session-1', gates });
    const repeated = await enqueueDelivery();
    expect(state.api).toHaveBeenCalledTimes(1);
    expect(repeated).toMatchObject({ created: false, intent: { id: intent.id, status: 'blocked' } });
    const freshTrip = tripFixture();
    freshTrip.movements[0].id = 'movement-1';
    const reviewed = await reviewBlockedTripExecution(scope, {
      intentId: intent.id, freshTrip, deviceId: 'device-current',
      clientTimestamp: '2026-08-23T13:00:00Z', location: null, reviewSource: 'network-no-store',
    });
    expect(reviewed.outcome).toBe('replaced');
    expect(reviewed.replacement?.requestId).not.toBe(intent.requestId);
    await syncTripOutbox({ scope, authenticationKey: 'session-1', gates });
    expect(JSON.parse(state.api.mock.calls[1][2].body)).toMatchObject({
      workflowCapability: 'driver-workflow-v2', requestId: reviewed.replacement?.requestId,
      movementId: 'movement-1', expectedVersion: 4,
    });
    const original = (await listTripIntents(scope)).find(row => row.id === intent.id);
    expect(original).toMatchObject({ requestId: intent.requestId, status: 'blocked', detail: responseBody, supersededById: reviewed.replacement?.id });
    expect(original?.workflowCapability).toBeUndefined();
    expect((await listTripIntents(scope)).find(row => row.id === reviewed.replacement?.id)?.status).toBe('done');
  });

  it('never adds capability or changes a legacy request after an ambiguous lost response', async () => {
    const { intent } = await enqueueDelivery();
    await mutateTripOutbox(scope, outbox => { delete outbox.intents[intent.id].workflowCapability; });
    state.api.mockRejectedValueOnce(new Error('network dropped'));
    await syncTripOutbox({ scope, authenticationKey: 'session-1', gates });
    const [retryable] = await listTripIntents(scope);
    expect(tripIntentMayBeReviewed(retryable)).toBe(false);
    const repeated = await enqueueDelivery();
    expect(repeated.intent.requestId).toBe(intent.requestId);
    await syncTripOutbox({ scope, authenticationKey: 'session-1', gates });
    const bodies = state.api.mock.calls.map(call => call[2].body);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toBe(bodies[1]);
    expect(JSON.parse(bodies[1])).not.toHaveProperty('workflowCapability');
  });

  it('surfaces custody refusal as needs-attention instead of spinning', async () => {
    await enqueueDelivery();
    state.api.mockRejectedValue(
      new ApiRequestError(409, 'Sign every required inspection first.', {
        reason: 'trip_custody_blocked',
      })
    );
    await syncTripOutbox({ scope, authenticationKey: 'session-1', gates });
    const [failed] = await listTripIntents(scope);
    expect(failed.status).toBe('needs_attention');
    expect(failed.reason).toBe('trip_custody_blocked');
    expect(failed.nextAttemptAt).not.toBeNull();
  });

  it('does not coalesce sync runs across tenant scopes', async () => {
    const secondScope = { orgId: 'org-2', userId: 'user-1' };
    await enqueueDelivery();
    await enqueueTripExecution(secondScope, {
      tripId: 'trip-2',
      command: 'acknowledge',
      snapshotVersion: 2,
      deviceId: 'device-1',
      clientTimestamp: '2026-08-23T12:00:00.000Z',
      captureLocation: false,
      location: null,
    });
    state.api.mockImplementation(async (url: string) =>
      url.includes('trip-2')
        ? {
            tripId: 'trip-2',
            tripNumber: 'TRIP-2',
            status: 'Released',
            version: 3,
            effect: 'acknowledged',
          }
        : receipt()
    );
    await Promise.all([
      syncTripOutbox({ scope, authenticationKey: 'session-1', gates }),
      syncTripOutbox({ scope: secondScope, authenticationKey: 'session-2', gates }),
    ]);
    expect(state.api).toHaveBeenCalledTimes(2);
    expect((await listTripIntents(scope))[0].status).toBe('done');
    expect((await listTripIntents(secondScope))[0].status).toBe('done');
  });
});

describe('a Trip action parked by an expired cookie', () => {
  it('revives when the same driver signs in again, and not for anyone else', async () => {
    // Same defect as the driver queue (F3): `blockedAuthenticationKey` was
    // written on a 401 and read by nobody, so a queued arrival or delivery was
    // terminal for the life of the install.
    await enqueueDelivery();
    state.api.mockRejectedValue(new ApiRequestError(401, 'sign in'));
    await syncTripOutbox({ scope, authenticationKey: 'session-1', gates });
    const [blocked] = await listTripIntents(scope);
    expect(blocked.status).toBe('blocked');
    expect(blocked.blockedUserId).toBe('user-1');

    // A different driver on the same phone gets nothing — and cannot, because
    // the document itself is keyed by actor.
    const other = { orgId: 'org-1', userId: 'user-2' };
    expect(await resumeAuthenticationTripIntents(other, 'session-2')).toBe(0);
    expect((await listTripIntents(scope))[0].status).toBe('blocked');

    expect(await resumeAuthenticationTripIntents(scope, 'session-2')).toBe(1);
    const [revived] = await listTripIntents(scope);
    expect(revived.status).toBe('queued');
    expect(revived.blockedAuthenticationKey).toBeNull();
    expect(revived.blockedUserId).toBeNull();
  });
});
