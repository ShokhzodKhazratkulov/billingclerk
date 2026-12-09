import { formatDateUTC } from "@/lib/date-utils";
export { isTripDateDayWindow } from "@/lib/trips/create-plan";

const DAY_LABEL_OPTIONS: Intl.DateTimeFormatOptions = {
  weekday: "short",
  month: "short",
  day: "numeric",
};

/**
 * Trips are planned on the UTC date-day grain, not as browser-local instants.
 * Rendering the stored midnight through the browser timezone moves the label
 * to the previous day for dispatchers west of UTC.
 */
export function formatTripDay(value: string | null): string {
  if (!value) return "Date not set";
  const label = formatDateUTC(value, DAY_LABEL_OPTIONS);
  return label === "—" ? "Date not set" : label;
}

export function formatTripWindow(
  plannedStartAt: string | null,
  plannedEndAt: string | null
): string {
  if (!plannedStartAt && !plannedEndAt) return "Date not set";
  const start = formatTripDay(plannedStartAt);
  const end = formatTripDay(plannedEndAt);
  if (!plannedStartAt) return `Through ${end}`;
  if (!plannedEndAt || start === end) return start;
  return `${start} – ${end}`;
}

/**
 * Driver-day Trips persist an inclusive UTC date-day window. That window is a
 * calendar fact, not two moments that should be shifted into the browser's
 * timezone. Explicitly timed Trips keep their instant-level display.
 */
