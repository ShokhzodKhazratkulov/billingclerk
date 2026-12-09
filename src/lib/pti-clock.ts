import { toDayStringInTimeZone } from './date-utils';
import { isValidPtiShiftDate } from './pti-day';
import { PTI_LOCATION_MAX_AGE_MS } from './pti-policy-contract';

/** Actual completion, not a supplied display day, authorizes a routine period. */
export function validPtiClock(input: { startedAt: Date; completedAt: Date; clientSignedAt?: Date | null }, receivedAt: Date, timeZone: string): boolean {
  const start = input.startedAt.getTime();
  const complete = input.completedAt.getTime();
  const signed = input.clientSignedAt?.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(complete) || start > complete || complete > receivedAt.getTime() + PTI_LOCATION_MAX_AGE_MS) return false;
  if (signed !== undefined && (!Number.isFinite(signed) || signed < start || Math.abs(signed - complete) > PTI_LOCATION_MAX_AGE_MS || signed > receivedAt.getTime() + PTI_LOCATION_MAX_AGE_MS)) return false;
  const day = toDayStringInTimeZone(input.completedAt, timeZone);
  return isValidPtiShiftDate(new Date(`${day}T00:00:00.000Z`), receivedAt, timeZone);
}
