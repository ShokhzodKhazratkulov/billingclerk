import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { bindPtiBeforeLoadingRig, capturePtiOperationPhase, parsePtiOperationContext } from './pti-operation-context';
import { validPtiOperation } from './pti-policy';
import { ACTOR } from './pti-fake-tx.fixture';
import { DEFAULT_PTI_POLICY } from './pti-policy-contract';
vi.mock('server-only', () => ({}));

const arrival = new Date('2026-09-12T12:00:00Z');
const loadOperation = { kind: 'load' as const, id: 'load' };
function fixture() {
  const state: { context: unknown; truckId: string | null; pickedUpAt: Date | null; arrivedAt: Date | null } = { context: null, truckId: null, pickedUpAt: null, arrivedAt: arrival };
  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(1),
    orgConfig: { findMany: vi.fn().mockResolvedValue([{ key: 'pti.policy', value: JSON.stringify({ ...DEFAULT_PTI_POLICY, requirement: 'required', beforeLoading: true, afterUnloading: true }) }]) },
    driver: { findFirst: vi.fn(async () => ({ truckId: state.truckId, trailerId: null })) },
    loadWorkflow: {
      findFirst: vi.fn(async () => ({ ptiOperationContext: state.context, pickupArrivedAt: state.arrivedAt, inTransitAt: state.pickedUpAt, load: { driverId: ACTOR.driverId, truckId: state.truckId, trailerId: null } })),
      update: vi.fn(async ({ data }: { data: { ptiOperationContext: unknown } }) => { state.context = data.ptiOperationContext; return {}; }),
    },
    tripStop: { findFirst: vi.fn(async () => ({ ptiOperationContext: state.context, actualArrivalAt: arrival, trip: { driverId: ACTOR.driverId, truckId: 'truck', trailerId: null }, pickupMovements: [] })) },
  };
  return { state, tx: tx as unknown as Prisma.TransactionClient };
}
describe('PTI operation rig snapshots', () => {
  it('binds a provisional arrival after assignment while preserving event and policy evidence', async () => {
    const { state, tx } = fixture();
    state.context = await capturePtiOperationPhase(ACTOR, { operation: loadOperation, phase: 'beforeLoading', eventAt: arrival, context: null }, tx);
    expect(parsePtiOperationContext(state.context)?.beforeLoading).toMatchObject({ truckId: null, required: true });
    state.truckId = 'assigned-truck';
    await bindPtiBeforeLoadingRig(ACTOR, loadOperation, tx);
    expect(parsePtiOperationContext(state.context)?.beforeLoading).toMatchObject({ truckId: 'assigned-truck', eventAt: arrival.toISOString(), policyVersion: 1, required: true });
    state.truckId = 'replacement-truck';
    await bindPtiBeforeLoadingRig(ACTOR, loadOperation, tx);
    expect(parsePtiOperationContext(state.context)?.beforeLoading?.truckId).toBe('assigned-truck');
  });
  it('captures missing context only from a durable, unpicked arrival', async () => {
    const { state, tx } = fixture();
    state.truckId = 'truck';
    await bindPtiBeforeLoadingRig(ACTOR, loadOperation, tx);
    expect(parsePtiOperationContext(state.context)?.beforeLoading?.eventAt).toBe(arrival.toISOString());
    state.context = null; state.pickedUpAt = new Date();
    await bindPtiBeforeLoadingRig(ACTOR, loadOperation, tx);
    expect(state.context).toBeNull();
    state.pickedUpAt = null; state.arrivedAt = null;
    await bindPtiBeforeLoadingRig(ACTOR, loadOperation, tx);
    expect(state.context).toBeNull();
  });
  it('keeps unloading on the original rig after reassignment and rejects a new-rig event report', async () => {
    const { state, tx } = fixture();
    state.truckId = 'original';
    state.context = await capturePtiOperationPhase(ACTOR, { operation: loadOperation, phase: 'beforeLoading', eventAt: arrival, context: null }, tx);
    state.truckId = 'replacement';
    state.context = await capturePtiOperationPhase(ACTOR, { operation: loadOperation, phase: 'afterUnloading', eventAt: arrival, context: state.context }, tx);
    expect(parsePtiOperationContext(state.context)?.afterUnloading?.truckId).toBe('original');
    const report = { purpose: 'afterUnloading' as const, operation: loadOperation };
    expect(await validPtiOperation(ACTOR, { truckId: 'replacement', trailerId: null }, report, tx, arrival)).toBe(false);
    expect(await validPtiOperation(ACTOR, { truckId: 'original', trailerId: null }, report, tx, arrival)).toBe(true);
  });
  it('uses a delivery-only stop arrival as a rig anchor without a pickup inspection debt', async () => {
    const { tx } = fixture();
    const result = await capturePtiOperationPhase(ACTOR, { operation: { kind: 'tripStop', id: 'delivery-stop' }, phase: 'beforeLoading', eventAt: arrival, context: null }, tx);
    expect(parsePtiOperationContext(result)?.beforeLoading).toMatchObject({ truckId: 'truck', required: false });
  });
  it('does not create after-unloading debt for a legacy operation without an arrival snapshot', async () => {
    const { tx } = fixture();
    expect(await capturePtiOperationPhase(ACTOR, { operation: loadOperation, phase: 'afterUnloading', eventAt: arrival, context: null }, tx)).toEqual({ version: 1 });
  });
  it('captures the current Driver rig even when the Load carries a different historical rig', async () => {
    const { state, tx } = fixture();
    state.truckId = 'current-truck';
    vi.mocked(tx.loadWorkflow.findFirst).mockResolvedValue({ ptiOperationContext: null, pickupArrivedAt: arrival, inTransitAt: null, load: { driverId: ACTOR.driverId, truckId: 'historical-truck', trailerId: 'historical-trailer' } } as never);
    const context = await capturePtiOperationPhase(ACTOR, { operation: loadOperation, phase: 'beforeLoading', eventAt: arrival, context: null }, tx);
    expect(parsePtiOperationContext(context)?.beforeLoading).toMatchObject({ truckId: 'current-truck', trailerId: null });
  });
});
