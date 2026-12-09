import { describe, it, expect } from 'vitest';
import { countsForMoney } from './dashboard-metrics';
import { markPaidIneligibleReason } from './mark-paid-eligibility';
import { excludeCod } from './billing-view-helpers';
import { loadCreateSchema, loadUpdateSchema } from './validation';
import { codCollectedCeilingCents, codProposalCents } from './settlement-policy';
describe('collection accounting boundaries', () => {
  it.each(['COP', 'COD'])('%s stays outside billing, AR and mark-paid eligibility', (paymentMethod) => {
    const load = { id: paymentMethod, paymentMethod, status: 'Delivered' };
    expect(countsForMoney(load as never)).toBe(false);
    expect(excludeCod([load] as never)).toEqual([]);
    expect(markPaidIneligibleReason({ paymentMethod, invoiceNumber: 'INV-1', invoiceStatus: 'Sent', billed: true })).toBe('cod');
  });
  it('validates explicit COP cents at the create/import boundary and retains instruction patches', () => {
    expect(loadCreateSchema.safeParse({ paymentMethod: 'COP' }).success).toBe(false);
    expect(loadCreateSchema.safeParse({ paymentMethod: 'COP', collectionAmountCents: 10.5 }).success).toBe(false);
    expect(loadCreateSchema.parse({ paymentMethod: 'COP', collectionAmountCents: 12345, collectionPayer: 'Pickup contact', collectionInstrument: 'cash' })).toMatchObject({ collectionAmountCents: 12345, paymentMethod: 'COP', collectionPayer: 'Pickup contact', collectionInstrument: 'cash' });
    expect(loadUpdateSchema.parse({ id: 'load', collectionAmountCents: null })).toMatchObject({ collectionAmountCents: null });
  });
  it('caps explicit COD recovery while legacy policy remains unchanged', () => {
    const allocation = { allocatedGrossCents: 10000, driverPayCents: 7000 };
    expect(codProposalCents('full', allocation)).toBe(10000);
    expect(codProposalCents('full', { ...allocation, collectionAmountCents: 1500 })).toBe(1500);
    expect(codCollectedCeilingCents({ ...allocation, collectionAmountCents: 1500 })).toBe(1500);
  });
});
