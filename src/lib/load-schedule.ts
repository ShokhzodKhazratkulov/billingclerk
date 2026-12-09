import { dayNumberUTC, parseDateDayStrict } from "@/lib/date-utils";

export const LOAD_SCHEDULE_ERROR = "Delivery date cannot be before pickup date.";

/** Compare calendar days, preserving UTC for persisted schedule dates. */
export function validLoadSchedule(pickup: Date | string | null | undefined, delivery: Date | string | null | undefined): boolean {
  if (!pickup || !delivery) return true;
  const from = pickup instanceof Date ? pickup : parseDateDayStrict(pickup);
  const to = delivery instanceof Date ? delivery : parseDateDayStrict(delivery);
  return from !== null && to !== null && dayNumberUTC(to) >= dayNumberUTC(from);
}
