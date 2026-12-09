import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tripFixture } from '../../test/trip-work-fixture';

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
  claimTripIntent,
  deferTripIntent,
  enqueueTripExecution,
  listTripIntents,
  pruneSettledTripIntents,
  reviewBlockedTripExecution,
} = await import('./trip-outbox');
const { TRIP_SETTLED_RETENTION_MS, mutateTripOutbox } = await import('./trip-outbox-store');

const scope = { orgId: 'org-1', userId: 'user-1' };

function enqueue(
  command: 'acknowledge' | 'start' | 'arrive_stop',
  patch: Partial<Parameters<typeof enqueueTripExecution>[1]> = {}
) {
  return enqueueTripExecution(scope, {
    tripId: 'trip-1',
    command,
    snapshotVersion: 7,
    deviceId: 'device-1',
    clientTimestamp: '2026-08-23T12:00:00.000Z',
    captureLocation: command === 'arrive_stop',
    location:
      command === 'arrive_stop'
        ? { lat: 40.1, lng: -74.2, accuracy: 9 }
        : null,
    ...(command === 'arrive_stop' ? { stopId: 'stop-1' } : {}),
    ...patch,
  });
}

beforeEach(() => state.store.clear());

describe('tenant-scoped Trip outbox', () => {
  it('isolates the same user across organizations', async () => {
    await enqueue('acknowledge');
    const otherScope = { orgId: 'org-2', userId: 'user-1' };
    expect(await listTripIntents(otherScope)).toEqual([]);
    expect(await listTripIntents(scope)).toHaveLength(1);
    expect([...state.store.keys()]).toContain(
      'billingclerk.trip.outbox.v1:org-1:user-1'
    );
  });

  it('serializes concurrent taps into a contiguous CAS chain', async () => {
    const [acknowledge, start] = await Promise.all([
      enqueue('acknowledge'),
      enqueue('start'),
    ]);
    expect(
      [acknowledge.intent.expectedVersion, start.intent.expectedVersion].sort()
    ).toEqual([7, 8]);
  });

  it('deduplicates a double tap under one stable request id', async () => {
    const first = await enqueue('arrive_stop');
    const second = await enqueue('arrive_stop');
    expect(second.created).toBe(false);
    expect(second.intent.id).toBe(first.intent.id);
    expect(second.intent.requestId).toBe(first.intent.requestId);
    expect(await listTripIntents(scope)).toHaveLength(1);
  });

  it('keeps the enqueue-time location and request id through replay', async () => {
    const { intent } = await enqueue('arrive_stop');
    const claimed = await claimTripIntent(scope, intent.id);
    await deferTripIntent(scope, intent.id, {
      status: 'retryable',
      nextAttemptAt: null,
      errorCode: 'network_unreachable',
      error: 'offline',
      reason: null,
      detail: null,
      refusalAttempts: 0,
      blockedAuthenticationKey: null,
    });
    const replay = await claimTripIntent(scope, intent.id);
    expect(replay?.requestId).toBe(intent.requestId);
    expect(replay?.requestId).toBe(claimed?.requestId);
    expect(replay?.location).toEqual({ lat: 40.1, lng: -74.2, accuracy: 9 });
    expect(replay?.attempts).toBe(2);
  });

  it('fails closed on incomplete movement and stop identity', async () => {
    await expect(enqueue('arrive_stop', { stopId: null })).rejects.toThrow(
      'Trip stop action scope is incomplete'
    );
    await expect(
      enqueueTripExecution(scope, {
        tripId: 'trip-1',
        command: 'deliver_movement',
        movementId: 'movement-1',
        snapshotVersion: 7,
        deviceId: 'device-1',
        clientTimestamp: '2026-08-23T12:00:00.000Z',
        captureLocation: false,
        location: null,
      })
    ).rejects.toThrow('Trip movement load scope is incomplete');
  });

  it('never rearms a terminal plan-change generation from a repeated tap', async () => {
    const first = await enqueue('arrive_stop', {
      snapshotVersion: 4,
      stopId: 'stop-end',
    });
    await deferTripIntent(scope, first.intent.id, {
      status: 'blocked',
      nextAttemptAt: null,
      errorCode: 'http_409',
      error: 'The Trip changed.',
      reason: 'stale_version',
      detail: { currentVersion: 6 },
      refusalAttempts: 0,
      blockedAuthenticationKey: null,
    });
    const repeated = await enqueue('arrive_stop', {
      snapshotVersion: 6,
      stopId: 'stop-end',
    });
    expect(repeated.created).toBe(false);
    expect(repeated.intent).toMatchObject({
      id: first.intent.id,
      requestId: first.intent.requestId,
      expectedVersion: 4,
      status: 'blocked',
      reason: 'stale_version',
    });
  });

  it('supersedes a stale generation and every descendant after fresh review', async () => {
    const first = await enqueue('arrive_stop', {
      snapshotVersion: 4,
      stopId: 'stop-end',
    });
    const descendant = await enqueue('start', { snapshotVersion: 4 });
    await deferTripIntent(scope, first.intent.id, {
      status: 'blocked',
      nextAttemptAt: null,
      errorCode: 'http_409',
      error: 'The Trip changed.',
      reason: 'stale_version',
      detail: { currentVersion: 6 },
      refusalAttempts: 0,
      blockedAuthenticationKey: null,
    });
    const result = await reviewBlockedTripExecution(scope, {
      intentId: first.intent.id,
      freshTrip: { ...tripFixture(), version: 6 },
      deviceId: 'device-2',
      clientTimestamp: '2026-08-23T13:00:00.000Z',
      location: { lat: 41, lng: -88, accuracy: 5 },
      reviewSource: 'network-no-store',
    });
    expect(result.outcome).toBe('replaced');
    expect(result.replacement).toMatchObject({
      expectedVersion: 6,
      status: 'queued',
      deviceId: 'device-2',
      location: { lat: 41, lng: -88, accuracy: 5 },
    });
    expect(result.replacement?.requestId).not.toBe(first.intent.requestId);
    const rows = await listTripIntents(scope);
    expect(rows.find((row) => row.id === first.intent.id)?.supersededById).toBe(
      result.replacement?.id
    );
    expect(
      rows.find((row) => row.id === descendant.intent.id)?.supersededAt
    ).not.toBeNull();
    expect(rows.filter((row) => row.supersededAt === null)).toHaveLength(1);
  });

  it('mints a new generation at the same Trip version after assignment repair', async () => {
    const first = await enqueueTripExecution(scope, {
      tripId: 'trip-1',
      loadId: 'load-2',
      movementId: 'movement-pickup',
      command: 'pickup_movement',
      snapshotVersion: 4,
      deviceId: 'device-1',
      clientTimestamp: '2026-08-23T12:00:00.000Z',
      captureLocation: false,
      location: null,
    });
    await deferTripIntent(scope, first.intent.id, {
      status: 'blocked',
      nextAttemptAt: null,
      errorCode: 'http_409',
      error: 'The child load assignment no longer matches the released Trip.',
      reason: 'trip_projection_blocked',
      detail: { loadId: 'load-2' },
      refusalAttempts: 0,
      blockedAuthenticationKey: null,
    });

    // Dispatch repaired Load.driverId without changing the Trip plan/version.
    // The no-store snapshot re-proves the exact movement and assignment, so a
    // new requestId at the SAME current CAS version is the safe retry.
    const result = await reviewBlockedTripExecution(scope, {
      intentId: first.intent.id,
      freshTrip: tripFixture(),
      deviceId: 'device-2',
      clientTimestamp: '2026-08-23T13:00:00.000Z',
      location: null,
      reviewSource: 'network-no-store',
    });

    expect(result.outcome).toBe('replaced');
    expect(result.replacement).toMatchObject({
      expectedVersion: 4,
      status: 'queued',
    });
    expect(result.replacement?.requestId).not.toBe(first.intent.requestId);
    expect(
      (await listTripIntents(scope)).find((row) => row.id === first.intent.id)
        ?.supersededById
    ).toBe(result.replacement?.id);
  });

  it('retires an already-satisfied effect without minting a duplicate', async () => {
    const first = await enqueue('arrive_stop', {
      snapshotVersion: 4,
      stopId: 'stop-end',
    });
    await deferTripIntent(scope, first.intent.id, {
      status: 'blocked', nextAttemptAt: null, errorCode: 'http_409',
      error: 'stale', reason: 'stale_version', detail: null,
      refusalAttempts: 0, blockedAuthenticationKey: null,
    });
    const trip = tripFixture();
    const result = await reviewBlockedTripExecution(scope, {
      intentId: first.intent.id,
      freshTrip: {
        ...trip,
        version: 6,
        stops: trip.stops.map((stop) =>
          stop.id === 'stop-end'
            ? { ...stop, status: 'Arrived' as const, actualArrivalAt: '2026-08-23T13:00:00.000Z' }
            : stop
        ),
      },
      deviceId: 'device-2',
      clientTimestamp: '2026-08-23T13:00:00.000Z',
      location: null,
      reviewSource: 'network-no-store',
    });
    expect(result).toMatchObject({ outcome: 'satisfied', replacement: null });
    expect((await listTripIntents(scope)).filter((row) => row.supersededAt === null)).toEqual([]);
  });

  it('does not replace a removed movement or a repairable custody refusal', async () => {
    const movement = await enqueueTripExecution(scope, {
      tripId: 'trip-1', loadId: 'load-2', movementId: 'movement-pickup',
      command: 'pickup_movement', snapshotVersion: 4, deviceId: 'device-1',
      clientTimestamp: '2026-08-23T12:00:00.000Z', captureLocation: false,
      location: null,
    });
    await deferTripIntent(scope, movement.intent.id, {
      status: 'blocked', nextAttemptAt: null, errorCode: 'http_409',
      error: 'stale', reason: 'stale_version', detail: null,
      refusalAttempts: 0, blockedAuthenticationKey: null,
    });
    const trip = tripFixture();
    const obsolete = await reviewBlockedTripExecution(scope, {
      intentId: movement.intent.id,
      freshTrip: {
        ...trip,
        version: 6,
        movements: trip.movements.filter((row) => row.id !== 'movement-pickup'),
      },
      deviceId: 'device-1', clientTimestamp: '2026-08-23T13:00:00.000Z',
      location: null,
      reviewSource: 'network-no-store',
    });
    expect(obsolete.outcome).toBe('obsolete');

    state.store.clear();
    const custody = await enqueue('arrive_stop');
    await deferTripIntent(scope, custody.intent.id, {
      status: 'needs_attention', nextAttemptAt: null, errorCode: 'http_409',
      error: 'evidence pending', reason: 'trip_custody_blocked', detail: null,
      refusalAttempts: 1, blockedAuthenticationKey: null,
    });
    const repeated = await enqueue('arrive_stop');
    expect(repeated.intent.status).toBe('needs_attention');
    await expect(
      reviewBlockedTripExecution(scope, {
        intentId: custody.intent.id, freshTrip: { ...tripFixture(), version: 9 },
        deviceId: 'device-1', clientTimestamp: '2026-08-23T13:00:00.000Z',
        location: null,
        reviewSource: 'network-no-store',
      })
    ).rejects.toThrow('cannot be replaced');
  });

  it('keeps the exact 30-day boundary and prunes only this tenant', async () => {
    await enqueue('acknowledge');
    await enqueue('start');
    await enqueue('arrive_stop');
    const otherScope = { orgId: 'org-2', userId: 'user-1' };
    await enqueueTripExecution(otherScope, {
      tripId: 'trip-2', command: 'acknowledge', snapshotVersion: 1,
      deviceId: 'device-1', clientTimestamp: '2026-08-23T12:00:00.000Z',
      captureLocation: false, location: null,
    });
    const now = Date.parse('2026-08-23T14:00:00.000Z');
    const key = [...state.store.keys()].find((row) => row.includes('org-1')) as string;
    const stored = JSON.parse(state.store.get(key) ?? '{}') as {
      intents: Record<string, {
        status: string;
        completedAt: string | null;
        supersededAt: string | null;
      }>;
    };
    const rows = Object.values(stored.intents);
    rows[0].status = 'done';
    rows[0].completedAt = new Date(now - TRIP_SETTLED_RETENTION_MS).toISOString();
    rows[1].status = 'done';
    rows[1].completedAt = new Date(now - TRIP_SETTLED_RETENTION_MS - 1).toISOString();
    rows[2].supersededAt = new Date(
      now - TRIP_SETTLED_RETENTION_MS - 1
    ).toISOString();
    state.store.set(key, JSON.stringify(stored));

    expect(await pruneSettledTripIntents(scope, now)).toBe(2);
    expect(await listTripIntents(scope)).toHaveLength(1);
    expect(await listTripIntents(otherScope)).toHaveLength(1);
  });
});


describe('upgrade review preserves the refused generation', () => {
  it('requires a fresh plan and new request before adding the current capability', async () => {
    const first = await enqueue('arrive_stop', { snapshotVersion: 4, stopId: 'stop-end' });
    await mutateTripOutbox(scope, outbox => { delete outbox.intents[first.intent.id].workflowCapability; });
    await deferTripIntent(scope, first.intent.id, {
      status: 'blocked', nextAttemptAt: null, errorCode: 'http_409', error: 'Update required',
      reason: 'update_required', detail: null, refusalAttempts: 0, blockedAuthenticationKey: null,
    });
    const reviewed = await reviewBlockedTripExecution(scope, { intentId: first.intent.id,
      freshTrip: { ...tripFixture(), version: 6 }, deviceId: 'device-2',
      clientTimestamp: '2026-08-23T13:00:00.000Z', location: null, reviewSource: 'network-no-store' });
    expect(reviewed.outcome).toBe('replaced');
    expect(reviewed.replacement?.workflowCapability).toBe('driver-workflow-v2');
    expect(reviewed.replacement?.requestId).not.toBe(first.intent.requestId);
    const original = (await listTripIntents(scope)).find(row => row.id === first.intent.id);
    expect(original?.workflowCapability).toBeUndefined();
    expect(original?.supersededById).toBe(reviewed.replacement?.id);
  });
});
