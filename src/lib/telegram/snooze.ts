/**
 * Idempotent "snooze 7 days" due-date math for the Telegram overdue card.
 *
 * The naive implementation (read Financials.dueDate, add 7 days, write) is
 * NOT idempotent: a Telegram callback_query re-delivery (our ack was slow) or
 * a fast double-tap before the buttons swap out both re-run the read-add-write,
 * stacking +14d/+21d/... onto the due date instead of +7d (audit #30).
 *
 * The fix anchors on "today" (a stable, re-computable value) instead of the
 * mutable stored dueDate. Every call made on the same UTC calendar day
 * produces the exact same output — replays and double-taps are no-ops.
 */
import { addDaysUTC } from "@/lib/date-utils";

const SNOOZE_DAYS = 7;

/**
 * UTC end-of-day (23:59:59.999) of (today UTC + 7 days).
 *
 * Idempotency contract: for any two calls with `now` values on the SAME UTC
 * calendar day (same-day re-taps, same-day callback replays), the result is
 * byte-identical — so re-delivery or double-tap can never stack additional
 * snooze time onto the due date. The only edge case is a re-delivery that
 * straddles a UTC midnight boundary, which lands the due date +1 day off
 * (worst case), versus unbounded +7d-per-replay stacking before this fix.
 */
export function snoozedDueDate(now: Date): Date {
  const target = addDaysUTC(now, SNOOZE_DAYS);
  const out = new Date(target);
  out.setUTCHours(23, 59, 59, 999);
  return out;
}
