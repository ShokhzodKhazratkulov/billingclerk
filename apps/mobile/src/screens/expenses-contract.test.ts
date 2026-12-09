import { describe, expect, it } from 'vitest';
import {
  EXPENSE_CATEGORY_LABELS,
  expenseCategoryLabel,
  expenseStatusTone,
} from './expenses-contract';

describe('expenseStatusTone', () => {
  it('is green only for Approved', () => {
    expect(expenseStatusTone('Approved')).toBe('success');
  });

  it('is red for Rejected', () => {
    expect(expenseStatusTone('Rejected')).toBe('danger');
  });

  it('is neutral for Submitted — no decorative signal while pending', () => {
    expect(expenseStatusTone('Submitted')).toBe('neutral');
  });
});

describe('expenseCategoryLabel', () => {
  it('title-cases every known category without a CSS transform', () => {
    expect(expenseCategoryLabel('fuel')).toBe('Fuel');
    expect(expenseCategoryLabel('toll')).toBe('Toll');
    expect(expenseCategoryLabel('lumper')).toBe('Lumper');
    expect(expenseCategoryLabel('repair')).toBe('Repair');
    expect(expenseCategoryLabel('other')).toBe('Other');
  });

  it('covers every category in the enum, none missing from the lookup', () => {
    const categories: (keyof typeof EXPENSE_CATEGORY_LABELS)[] = [
      'fuel',
      'toll',
      'lumper',
      'repair',
      'other',
    ];
    for (const category of categories) {
      expect(EXPENSE_CATEGORY_LABELS[category]).toBeTruthy();
    }
  });
});
