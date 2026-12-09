/**
 * What `expenses-screen.tsx` DECIDES (composition rebuild, B3b).
 *
 * Zero server imports, zero RN imports. This module owns the expense status
 * word's tone and the category label — the screen used to lean on a CSS
 * `textTransform: 'capitalize'` to title-case the raw enum value, the only
 * capitalize-transform anywhere in the app (S16). A lookup table is the
 * honest fix: it says the word once, instead of asking every future locale
 * or category rename to keep matching a transform nobody else uses.
 */
import type { ExpenseCategory } from '@/lib/expense-form';
import type { MobileExpenseRow } from '@/lib/finance-schemas';

export type ExpenseStatusTone = 'success' | 'danger' | 'neutral';

/** Green only for a genuinely Approved claim; red for Rejected; neutral while
 *  Submitted and awaiting a decision — never a decorative in-between tone. */
export function expenseStatusTone(status: MobileExpenseRow['status']): ExpenseStatusTone {
  if (status === 'Approved') return 'success';
  if (status === 'Rejected') return 'danger';
  return 'neutral';
}

export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  fuel: 'Fuel',
  toll: 'Toll',
  lumper: 'Lumper',
  repair: 'Repair',
  other: 'Other',
};

/**
 * Accepts a bare `string`, not just `ExpenseCategory`: a locally queued claim
 * (`driver-outbox-types.ts`) stores its category as an untyped `string` on the
 * durable outbox record, the same way the server's own row can in principle
 * carry a category this build predates. An unrecognized value still renders —
 * the raw string — rather than throwing on a driver's own pending claim.
 */
export function expenseCategoryLabel(category: string): string {
  return EXPENSE_CATEGORY_LABELS[category as ExpenseCategory] ?? category;
}
