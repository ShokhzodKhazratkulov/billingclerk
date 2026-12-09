/** Client-safe Auto-find form adapters. Money remains integer cents. */
import { normalizeDollarInput, toCents } from "../money";

export const TRIP_METERS_PER_MILE = 1_609.344;

function text(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value.trim() : "";
}

export function optionalNumberInput(value: FormDataEntryValue | null): number | null {
  const raw = text(value);
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export function moneyCentsInput(
  value: FormDataEntryValue | null,
  optional: boolean
): number | null {
  const normalized = normalizeDollarInput(text(value));
  if (normalized === "" && optional) return null;
  if (normalized === null || normalized === "") return Number.NaN;
  return toCents(normalized);
}

/** HTML number inputs require an unformatted number, never a comma string. */
export function milesInputValue(meters: number): number {
  return Number((meters / TRIP_METERS_PER_MILE).toFixed(3));
}
