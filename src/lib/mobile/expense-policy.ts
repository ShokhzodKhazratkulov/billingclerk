// Relative, not the `@/` alias: this module is imported by the Expo app through
// `@billingclerk/shared`, whose tsconfig maps `@/` to MOBILE source. It must
// stay ZERO-server-import (C-8) — only date-utils, which is itself pure.
import { addDaysUTC, toDayStringUTC } from "../date-utils";

/**
 * The expense-claim acceptance policy, owned ONCE for both sides.
 *
 * The server schema enforces these numbers; the mobile form draws its inline
 * errors from the same import. They used to be paired literals pinned by twin
 * tests — that catches drift after the fact, this makes drift impossible.
 */

/** Maximum expense claim: $1,000,000 in integer cents. */
export const MAX_EXPENSE_CENTS = 1_000_000_00;

/** Maximum note length, characters. */
export const MAX_EXPENSE_NOTE = 500;

/** How far back an incurred day may plausibly reach. */
export const EXPENSE_DAY_FLOOR_DAYS = 730;

/** Tolerance for a phone clock running ahead of the server, in days. */
export const EXPENSE_DAY_SKEW_DAYS = 1;

/** A real YYYY-MM-DD calendar day — the round-trip rejects 2026-02-31, which
 *  Date.UTC would otherwise silently roll into March. Total over garbage. */
export function isRealCalendarDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(date.getTime())) return false;
  return toDayStringUTC(date) === day;
}

export type ExpenseDayIssue = "format" | "future" | "too-old";

/**
 * Why an incurred day can't be accepted, or null when it can.
 *
 * Window: [today − EXPENSE_DAY_FLOOR_DAYS, today + EXPENSE_DAY_SKEW_DAYS],
 * compared at DAY grain — day strings compare lexicographically, so string
 * comparison IS day comparison, and a wall-clock compare would shave the
 * boundary day off the floor.
 */
export function expenseDayIssue(
  day: string,
  now: Date = new Date()
): ExpenseDayIssue | null {
  if (!isRealCalendarDay(day)) return "format";
  if (day > toDayStringUTC(addDaysUTC(now, EXPENSE_DAY_SKEW_DAYS))) {
    return "future";
  }
  if (day < toDayStringUTC(addDaysUTC(now, -EXPENSE_DAY_FLOOR_DAYS))) {
    return "too-old";
  }
  return null;
}

/** UTC-midnight Date for an accepted day — how the server stores it, so a
 *  stored day cannot drift backwards when read in a US time zone. */
export function expenseDayToUtcDate(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
