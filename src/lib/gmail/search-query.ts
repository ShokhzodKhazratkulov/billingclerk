/**
 * Client-safe Gmail search query construction.
 *
 * Gmail accepts its web search syntax through the API `q` parameter. Date-only
 * values in this app are UTC calendar days, so emit epoch-second boundaries
 * instead of Gmail's slash-date form (which Gmail interprets in Pacific time).
 */
import {
  addDaysUTC,
  parseDateDay,
  toDayStringUTC,
} from "@/lib/date-utils";

export interface GmailSearchQueryInput {
  query?: string | null;
  exactMatch?: boolean;
  from?: string | null;
  to?: string | null;
}

function normalizedSearchText(value: string | null | undefined): string {
  return value?.replace(/\s+/g, " ").trim() ?? "";
}

function validDateDay(value: string | null | undefined): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = parseDateDay(value);
  if (!parsed || toDayStringUTC(parsed) !== value) return null;
  return parsed;
}

function epochSeconds(value: Date): number {
  return Math.floor(value.getTime() / 1_000);
}

function exactPhrase(value: string): string {
  const escaped = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"${escaped}"`;
}

/**
 * Build the value for Gmail's `q` parameter.
 *
 * `to` is an inclusive app date-day, while Gmail's `before:` boundary is
 * exclusive, so the emitted boundary is midnight UTC on the following day.
 * Invalid date-day strings are ignored rather than normalized by JavaScript
 * (for example, 2026-02-30 must never silently become a March filter).
 */
export function buildGmailSearchQuery({
  query,
  exactMatch = false,
  from,
  to,
}: GmailSearchQueryInput): string {
  const terms: string[] = [];
  const text = normalizedSearchText(query);
  if (text) terms.push(exactMatch ? exactPhrase(text) : text);

  const fromDate = validDateDay(from);
  if (fromDate) terms.push(`after:${epochSeconds(fromDate)}`);

  const toDate = validDateDay(to);
  if (toDate) {
    terms.push(`before:${epochSeconds(addDaysUTC(toDate, 1))}`);
  }

  return terms.join(" ");
}
