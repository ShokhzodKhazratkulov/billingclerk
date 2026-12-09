import { describe, it, expect, vi } from 'vitest';
import { assertCollectionInstructionsEditableTx } from './collection-instructions';
const current = { id: 'load-a', status: 'Pending', paymentMethod: 'COP', collectionAmountCents: 40000, driverWorkflow: { state: 'Assigned' } };
const tx = (report: unknown = null, movement: unknown = null) => ({ codCollection: { findFirst: vi.fn().mockResolvedValue(report) }, vehicleMovement: { findFirst: vi.fn().mockResolvedValue(movement) } });
describe('collection instruction write boundary', () => {
  it('allows an atomic method/amount change before work', async () => {
    await expect(assertCollectionInstructionsEditableTx(tx() as never, 'org-a', current, { paymentMethod: 'COD', collectionAmountCents: 30000 })).resolves.toBeUndefined();
  });
  it('requires explicit COP due, preserving null vs zero', async () => {
    await expect(assertCollectionInstructionsEditableTx(tx() as never, 'org-a', { ...current, paymentMethod: 'BILL', collectionAmountCents: null }, { paymentMethod: 'COP' })).rejects.toThrow('amount');
    await expect(assertCollectionInstructionsEditableTx(tx() as never, 'org-a', current, { collectionAmountCents: 0 })).resolves.toBeUndefined();
  });
  it.each([{ status: 'In Transit' }, { driverWorkflow: { state: 'Loading' } }])('freezes instructions after work begins %j', async (patch) => {
    await expect(assertCollectionInstructionsEditableTx(tx() as never, 'org-a', { ...current, ...patch }, { collectionAmountCents: 39999 })).rejects.toThrow('locked');
  });
  it('preserves an existing report obligation and an arrived Trip stop', async () => {
    for (const db of [tx({ loadId: current.id }), tx(null, { id: 'movement-a' })]) {
      await expect(assertCollectionInstructionsEditableTx(db as never, 'org-a', current, { paymentMethod: 'COD' })).rejects.toThrow('reconcile');
    }
  });
  it('allows unrelated and identical patches even after work', async () => {
    const db = tx({ loadId: current.id });
    await expect(assertCollectionInstructionsEditableTx(db as never, 'org-a', { ...current, status: 'Delivered' }, { collectionAmountCents: 40000 })).resolves.toBeUndefined();
    expect(db.codCollection.findFirst).not.toHaveBeenCalled();
  });
  it('treats changing legacy COD gross as changing the collection due', async () => {
    await expect(assertCollectionInstructionsEditableTx(tx({ loadId: current.id }) as never, 'org-a', { ...current, paymentMethod: 'COD', collectionAmountCents: null }, {}, true)).rejects.toThrow('reconcile');
  });
});
