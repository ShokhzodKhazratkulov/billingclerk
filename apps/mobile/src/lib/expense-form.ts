import { toCents } from '@billingclerk/shared/money';
import {
  MAX_EXPENSE_CENTS,
  MAX_EXPENSE_NOTE,
  expenseDayIssue,
  isRealCalendarDay,
  type ExpenseDayIssue,
} from '@billingclerk/shared/mobile/expense-policy';
import type { SubmitExpenseRequest } from '@/lib/finance';

/**
 * Pure form logic for the expense submit form, extracted from the screen so
 * each rule has a test (screens have no render-test tooling in this repo).
 *
 * The acceptance policy (amount ceiling, note cap, day window) is imported
 * from the SAME module the server schema enforces — one authority, no paired
 * literals to drift.
 */

export type ExpenseCategory = SubmitExpenseRequest['category'];

export {
  MAX_EXPENSE_CENTS,
  MAX_EXPENSE_NOTE,
  expenseDayIssue,
  type ExpenseDayIssue,
};

/**
 * Today on the PHONE's calendar, as YYYY-MM-DD.
 *
 * Deliberately not UTC: `toISOString()` flips to tomorrow at 8pm ET, which is
 * exactly when evening fuel stops get filed. The server still stores the day
 * at UTC midnight — only the DEFAULT the driver sees comes from their clock.
 */
export function todayLocalDay(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Free-typed money → integer cents, or NaN when the text is not money.
 *
 * NOT `parseAppliedCents`: that parser strips commas as thousands separators,
 * so a driver on a locale keyboard whose decimal key types ',' turns
 * "125,50" into $12,550.00 — a 100x claim that passes every range check. An
 * expense has no per-load ceiling to catch it, so the parser must:
 *  - treat ONE comma followed by 1-2 trailing digits as the decimal ("125,50")
 *  - refuse every other comma ("1,234" is ambiguous between 1234 and 1.234)
 *  - refuse more than 2 decimal places instead of silently rounding
 */
export function parseExpenseAmountCents(value: string): number {
  const stripped = value.replace(/[$\s]/g, '');
  const normalized = /^[^,]*,\d{1,2}$/.test(stripped)
    ? stripped.replace(',', '.')
    : stripped;
  // Load-bearing, not belt-and-suspenders: the delegate below (`toCents`)
  // ITSELF strips commas as thousands separators and returns 0 for garbage,
  // so any comma that slips past normalization must die here, before the
  // digits regex, never inside the delegate.
  if (normalized.includes(',')) return Number.NaN;
  if (!/^(\d+(\.\d{1,2})?|\.\d{1,2})$/.test(normalized)) return Number.NaN;
  return toCents(normalized);
}

/** A real YYYY-MM-DD calendar day — kept under its established local name. */
export const isCalendarDay = isRealCalendarDay;

/** The driver-facing copy for each policy rejection. */
export const EXPENSE_DAY_ERRORS: Record<ExpenseDayIssue, string> = {
  format: 'Use YYYY-MM-DD.',
  future: 'That date is in the future.',
  'too-old': 'More than two years ago — check the date.',
};

/** Client idempotency key. Must satisfy the server's requestId schema:
 *  8-128 chars of [A-Za-z0-9._:-]. */
export function newExpenseRequestId(): string {
  const entropy = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `expense-${entropy}`;
}

export interface ExpenseDraft {
  category: ExpenseCategory;
  amountText: string;
  dateText: string;
  note: string;
}

export function emptyDraft(): ExpenseDraft {
  return {
    category: 'fuel',
    amountText: '',
    dateText: todayLocalDay(),
    note: '',
  };
}
