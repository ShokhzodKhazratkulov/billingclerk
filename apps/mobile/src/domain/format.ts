import { formatDateUTC as canonicalFormatDateUTC } from '@billingclerk/shared/date-utils';
import { formatUSD } from '@billingclerk/shared/money';
import type { Cents } from './types';

const usdWholeDollarFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

const shortDateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
});

const longLocalDateFormatter = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
});

export function cents(value: number): Cents {
  if (!Number.isSafeInteger(value)) throw new Error('Money must be integer cents.');
  return value as Cents;
}

export function formatMoney(value: Cents | null): string {
  if (value === null) return '—';
  return usdWholeDollarFormatter.format(value / 100);
}

/** Settlement/document money must preserve every authoritative ledger cent. */
export function formatMoneyExact(value: Cents | null): string {
  if (value === null) return '—';
  return formatUSD(value);
}

export function formatDate(value: string | null, fallback = 'Not scheduled'): string {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return fallback;
  return shortDateFormatter.format(date);
}

/** Date-day documents render in UTC so US time zones never show the prior day. */
export function formatDateUTC(
  value: string | null,
  fallback = 'Not scheduled'
): string {
  if (!value) return fallback;
  const formatted = canonicalFormatDateUTC(value, {
    month: 'short',
    day: 'numeric',
  });
  return formatted === '—' ? fallback : formatted;
}

/**
 * Today's local date, spelled out for a screen headline — "Monday, September 8".
 *
 * LOCAL, deliberately: this dates the device the driver or office user is
 * holding right now, unlike `formatDateUTC`'s ledger documents, which must
 * read the same day in every time zone.
 */
export function formatLongLocalDate(date: Date = new Date()): string {
  return longLocalDateFormatter.format(date);
}

export function shortLocation(value: string): string {
  const parts = value.split(',').map((part) => part.trim());
  return parts.slice(0, 2).join(', ');
}

/** `TripStatusEnum`-style camel status → space-separated words, e.g. "AtRisk" → "At Risk". */
export function readableStatus(status: string): string {
  return status.replace(/([a-z])([A-Z])/g, '$1 $2');
}
