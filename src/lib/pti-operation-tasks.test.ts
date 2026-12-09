import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { getPtiOperationTasks } from './pti-operation-tasks';
import { DEFAULT_PTI_POLICY } from './pti-policy-contract';
import { ACTOR } from './pti-fake-tx.fixture';
vi.mock('server-only', () => ({}));
vi.mock('./pti-policy', () => ({
  readPtiOccurrence: vi.fn(async (_actor, _rig, _policy, _date, context: { operation: { id: string } }) => ({
    occurrenceKey: context.operation.id,
    inspectionId: context.operation.id === 'load-200' ? null : 'accepted',
    locationRequired: false,
  })),
}));

describe('PTI operation task eligibility', () => {
  it('retains a pending unloading after a full page of already completed occurrences', async () => {
    const rows = Array.from({ length: 201 }, (_, index) => ({ id: `workflow-${String(index).padStart(3, '0')}`, loadId: `load-${index}`, inTransitAt: new Date(), ptiOperationContext: { version: 1, afterUnloading: { driverId: ACTOR.driverId, truckId: 'truck', trailerId: null, eventAt: '2026-09-11T12:00:00Z', policyVersion: 1, required: true, timeZone: 'UTC' } }, load: { orderId: `Order ${index}`, driverId: ACTOR.driverId, truckId: 'truck', trailerId: null } }));
    const findMany = vi.fn(async (args: { where: { id?: { gt: string } }; take: number }) => rows.filter((row) => !args.where.id || row.id > args.where.id.gt).slice(0, args.take));
    const tx = { loadWorkflow: { findMany }, tripStop: { findMany: vi.fn().mockResolvedValue([]) }, ptiPolicyException: { findUnique: vi.fn().mockResolvedValue(null) } } as unknown as Prisma.TransactionClient;
    const tasks = await getPtiOperationTasks(ACTOR, [{ id: 'rig', truckId: 'truck', trailerId: null, tripId: null }], { ...DEFAULT_PTI_POLICY, requirement: 'required', afterUnloading: true }, tx);
    expect(tasks).toEqual([expect.objectContaining({ operation: { kind: 'load', id: 'load-200' }, equipmentId: 'rig', required: true })]);
    expect(findMany).toHaveBeenCalledTimes(2);
  });
  it('keeps the original rig debt after a different rig and driver are assigned', async () => {
    const phase = { driverId: ACTOR.driverId, truckId: 'old-truck', trailerId: 'old-trailer', eventAt: '2026-09-11T12:00:00Z', policyVersion: 1, required: true, timeZone: 'UTC' };
    const tx = { loadWorkflow: { findMany: vi.fn().mockResolvedValue([{ id: 'workflow', loadId: 'load-200', inTransitAt: new Date(), ptiOperationContext: { version: 1, afterUnloading: phase }, load: { orderId: 'Completed load', driverId: 'replacement-driver', truckId: 'new-truck', trailerId: null } }]) }, tripStop: { findMany: vi.fn().mockResolvedValue([]) }, ptiPolicyException: { findUnique: vi.fn().mockResolvedValue(null) } } as unknown as Prisma.TransactionClient;
    const tasks = await getPtiOperationTasks(ACTOR, [{ id: 'new-rig', truckId: 'new-truck', trailerId: null, tripId: null }], DEFAULT_PTI_POLICY, tx);
    expect(tasks).toEqual([expect.objectContaining({ truckId: 'old-truck', trailerId: 'old-trailer', equipmentId: null, officeExceptionRequired: true, required: true })]);
  });
  it('does not invent a debt from legacy operation rows without a captured context', async () => {
    const tx = { loadWorkflow: { findMany: vi.fn().mockResolvedValue([{ id: 'legacy', loadId: 'load-200', ptiOperationContext: null, inTransitAt: new Date(), load: { orderId: 'Legacy', truckId: 'truck', trailerId: null } }]) }, tripStop: { findMany: vi.fn().mockResolvedValue([]) }, ptiPolicyException: { findUnique: vi.fn().mockResolvedValue(null) } } as unknown as Prisma.TransactionClient;
    expect(await getPtiOperationTasks(ACTOR, [], { ...DEFAULT_PTI_POLICY, requirement: 'required', beforeLoading: true, afterUnloading: true }, tx)).toEqual([]);
  });
});
