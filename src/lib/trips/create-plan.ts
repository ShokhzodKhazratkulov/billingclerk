import { parseDateDayStrict } from "@/lib/date-utils";

export type TripTimingMode = "day" | "exact" | "later";

export interface TripTimingDraft {
  mode: TripTimingMode;
  day: string;
  startLocal: string;
  endLocal: string;
}

export type TripTimingPlan =
  | { ok: true; plannedStartAt: string | null; plannedEndAt: string | null }
  | { ok: false; field: "day" | "startLocal" | "endLocal"; message: string };

export function isTripDateDayWindow(
  plannedStartAt: string | null,
  plannedEndAt: string | null
): boolean {
  if (!plannedStartAt || !plannedEndAt) return false;
  const start = new Date(plannedStartAt);
  const end = new Date(plannedEndAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return false;
  return start.getTime() <= end.getTime() &&
    start.getUTCHours() === 0 &&
    start.getUTCMinutes() === 0 &&
    start.getUTCSeconds() === 0 &&
    start.getUTCMilliseconds() === 0 &&
    end.getUTCHours() === 23 &&
    end.getUTCMinutes() === 59 &&
    end.getUTCSeconds() === 59 &&
    end.getUTCMilliseconds() === 999;
}

function localDateTimeInput(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Reconstructs the editable form meaning without formatting date-days as local instants. */
export function tripTimingDraftFromPlan(
  plannedStartAt: string | null,
  plannedEndAt: string | null,
  fallbackDay: string
): TripTimingDraft {
  if (!plannedStartAt && !plannedEndAt) {
    return { mode: "later", day: fallbackDay, startLocal: "", endLocal: "" };
  }
  if (isTripDateDayWindow(plannedStartAt, plannedEndAt)) {
    return {
      mode: "day",
      day: plannedStartAt!.slice(0, 10),
      startLocal: "",
      endLocal: "",
    };
  }
  return {
    mode: "exact",
    day: fallbackDay,
    startLocal: plannedStartAt ? localDateTimeInput(plannedStartAt) : "",
    endLocal: plannedEndAt ? localDateTimeInput(plannedEndAt) : "",
  };
}

function strictLocalInstant(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  if (hour > 23 || minute > 59) return null;
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (
    Number.isNaN(date.getTime()) ||
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) return null;
  return date;
}

/** One create form supports a date-day, exact instants, or an unscheduled shell. */
export function planTripTiming(input: TripTimingDraft): TripTimingPlan {
  if (input.mode === "later") {
    return { ok: true, plannedStartAt: null, plannedEndAt: null };
  }
  if (input.mode === "day") {
    if (!parseDateDayStrict(input.day)) {
      return { ok: false, field: "day", message: "Choose a valid Trip day." };
    }
    return {
      ok: true,
      plannedStartAt: `${input.day}T00:00:00.000Z`,
      plannedEndAt: `${input.day}T23:59:59.999Z`,
    };
  }
  const start = strictLocalInstant(input.startLocal);
  if (!start) {
    return { ok: false, field: "startLocal", message: "Choose a valid start date and time." };
  }
  if (!input.endLocal) {
    return { ok: true, plannedStartAt: start.toISOString(), plannedEndAt: null };
  }
  const end = strictLocalInstant(input.endLocal);
  if (!end) {
    return { ok: false, field: "endLocal", message: "Choose a valid end date and time." };
  }
  if (end.getTime() < start.getTime()) {
    return { ok: false, field: "endLocal", message: "End time must be after the start time." };
  }
  return {
    ok: true,
    plannedStartAt: start.toISOString(),
    plannedEndAt: end.toISOString(),
  };
}
