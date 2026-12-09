import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import type { PtiOperationTask } from '@/lib/pti-operation-tasks';

const mocks = vi.hoisted(() => ({ tasks: vi.fn(), driverLock: vi.fn(), begin: vi.fn(), claim: vi.fn(), store: vi.fn(), audit: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/pti-operation-tasks', () => ({ getRequiredPtiTripTasks: mocks.tasks }));
vi.mock('@/lib/p6/load-update-guard', () => ({ lockLoadDriverRowsTx: mocks.driverLock }));
vi.mock('@/lib/audit-critical', () => ({ logActionCritical: mocks.audit }));
vi.mock('./command-store', () => ({ beginTripCommand: mocks.begin, storeTripCommand: mocks.store, idempotencyCollision: () => ({ ok: false, code: 'idempotency_collision' }) }));
vi.mock('./write-core', async (original) => ({ ...await original<typeof import('./write-core')>(), claimTripVersion: mocks.claim }));
import { completeTrip } from './complete';

const actor = { orgId: 'org-1', userId: 'owner-1', email: 'owner@example.test', role: 'owner' as const };
function txFor(driverId = 'driver-1') {
  return {
    trip: { findFirst: vi.fn().mockResolvedValueOnce({ driverId: 'driver-1', tripLoads: [{ loadId: 'load-1' }] })
      .mockResolvedValueOnce({ id: 'trip-1', tripNumber: 'T-1', driverId, status: 'AllDelivered', version: 3 })
      .mockResolvedValueOnce({ id: 'trip-1', actualMiles: 100, movements: [], ptiInspections: [], tripLoads: [] }) },
    $executeRaw: vi.fn(async () => 1),
    $queryRaw: vi.fn(async () => []),
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.begin.mockResolvedValue({ kind: 'fresh', payloadHash: 'hash' });
  mocks.claim.mockResolvedValue(4);
  mocks.tasks.mockResolvedValue([]);
});
describe('office Trip closeout required PTI', () => {
  it('a general office warning override cannot bypass an owed unloading inspection', async () => {
    const task: PtiOperationTask = { purpose: 'afterUnloading', operation: { kind: 'tripStop', id: 'stop-1' }, tripId: 'trip-1', equipmentId: null, label: 'Newark', inspectionId: null, locationRequired: false, required: true, officeExceptionRequired: true, occurrenceKey: 'pti-original-rig', truckId: 'original-truck', trailerId: null };
    mocks.tasks.mockResolvedValue([task]);
    const tx = txFor();
    const result = await completeTrip(tx as unknown as Prisma.TransactionClient, actor, 'trip-1', { requestId: 'closeout-1', expectedVersion: 3, overrideReason: 'Mileage reviewed' });
    expect(result).toMatchObject({ ok: false, code: 'trip_closeout_blocked', details: { closeout: { hardBlockers: [{ code: 'required_pti', subjectId: task.occurrenceKey }] } } });
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(mocks.store).not.toHaveBeenCalled();
  });
  it('completes after all owed tasks are satisfied by evidence or explicit PTI exceptions', async () => {
    const tx = txFor();
    const result = await completeTrip(tx as unknown as Prisma.TransactionClient, actor, 'trip-1', { requestId: 'closeout-1', expectedVersion: 3 });
    expect(result).toMatchObject({ ok: true, receipt: { status: 'Completed', version: 4 } });
    expect(mocks.tasks).toHaveBeenCalledWith(tx, actor.orgId, 'trip-1');
    expect(mocks.driverLock.mock.invocationCallOrder[0]).toBeLessThan(mocks.begin.mock.invocationCallOrder[0]!);
  });
  it('refuses when the driver changed between assignment discovery and the locked read', async () => {
    const result = await completeTrip(txFor('driver-2') as unknown as Prisma.TransactionClient, actor, 'trip-1', { requestId: 'closeout-1', expectedVersion: 3 });
    expect(result).toMatchObject({ ok: false, code: 'stale_version' });
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(mocks.tasks).not.toHaveBeenCalled();
  });
});
