import { describe, expect, it } from 'vitest';
import { collectionOutcomeError, collectionReportMatchesStage, collectionStageForMethod, isDriverCollectionMethod } from './collection-method';

describe('driver collection obligations', () => {
  it('assigns COP only to pickup and COD only to delivery; terms are not methods', () => {
    expect(collectionStageForMethod('COP')).toBe('Pickup');
    expect(collectionStageForMethod('COD')).toBe('Delivery');
    for (const other of ['BILL', 'Immediately', 'Due on Receipt', '', null]) {
      expect(collectionStageForMethod(other)).toBeNull();
      expect(isDriverCollectionMethod(other)).toBe(false);
    }
  });
  it('limits stage-less historical reports to COD delivery', () => {
    expect(collectionReportMatchesStage('COD', {}, 'Delivery')).toBe(true);
    expect(collectionReportMatchesStage('COP', {}, 'Pickup')).toBe(false);
    expect(collectionReportMatchesStage('COD', { collectionStage: 'Pickup' }, 'Delivery')).toBe(false);
    expect(collectionReportMatchesStage('COP', { collectionStage: 'Pickup' }, 'Pickup')).toBe(true);
    expect(collectionReportMatchesStage('COP', { collectionStage: 'Pickup' }, 'Delivery')).toBe(false);
  });
  it.each([
    ['full', 100, 100], ['partial', 20, 100], ['none', 0, 100], ['office', 0, 100], ['other', 0, 100],
  ])('accepts honest %s outcome', (outcome, amount, due) => {
    expect(collectionOutcomeError(String(outcome), Number(amount), Number(due))).toBeNull();
  });
  it.each([
    ['full', 99], ['none', 1], ['office', 100], ['partial', 0], ['partial', 100], ['other', 101], ['full', NaN], ['partial', 0.5],
  ])('refuses inconsistent %s amount %s', (outcome, amount) => {
    expect(collectionOutcomeError(String(outcome), Number(amount), 100)).not.toBeNull();
  });
});
