import { describe, it, expect } from 'vitest';
import { collectionDueCents } from './collection-amount';
const load = { paymentMethod: 'COD', financials: { grossRate: 10000, driverPay: 7000, netProfit: 3000 }, compensation: null };
describe('collection amount contract', () => {
  it('uses exact explicit cents over gross and preserves a real zero', () => {
    expect(collectionDueCents({ ...load, paymentMethod: 'COP', collectionAmountCents: 3500 })).toBe(3500);
    expect(collectionDueCents({ ...load, collectionAmountCents: 0 })).toBe(0);
  });
  it('only historical COD inherits gross; unknown COP never becomes zero', () => {
    expect(collectionDueCents(load)).toBe(10000);
    expect(collectionDueCents({ ...load, paymentMethod: 'COP' })).toBeNull();
    expect(collectionDueCents({ ...load, paymentMethod: 'BILL', collectionAmountCents: 100 })).toBeNull();
  });
  it.each([-1, 0.5, Number.NaN, Infinity])('refuses malformed cents %s', (amount) => {
    expect(() => collectionDueCents({ ...load, collectionAmountCents: amount })).toThrow();
  });
});
