/**
 * Pure fuel arithmetic (C-5): gallons in integer thousandths, money in
 * integer cents, every division rounded ONCE at the display edge through
 * money.ts. Garbage throws, never coerces to 0.
 * ZERO-SERVER-IMPORT: money.ts + vocabulary only.
 */
import { MoneyError, roundCents } from "@/lib/money";
import { MAX_GALLONS_THOUSANDTHS } from "./vocabulary";

/** "12.345" / "12" / "1,234.5" → thousandths of a gallon; null when unreadable. */
export function parseGallonsToThousandths(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const text = typeof value === "number" ? String(value) : value.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{1,3})?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  const thousandths = Number(whole) * 1000 + Number((frac + "000").slice(0, 3));
  if (thousandths <= 0 || thousandths > MAX_GALLONS_THOUSANDTHS) return null;
  return thousandths;
}

export function formatGallons(thousandths: number): string {
  const whole = Math.trunc(thousandths / 1000);
  const frac = thousandths % 1000;
  return frac === 0 ? whole.toLocaleString() : `${whole.toLocaleString()}.${String(frac).padStart(3, "0").replace(/0+$/, "")}`;
}

/** Cents per gallon, rounded half-up — display only, never stored. */
export function pricePerGallonCents(totalCents: number, gallonsThousandths: number): number {
  if (!Number.isInteger(totalCents) || totalCents < 0) throw new MoneyError(`pricePerGallonCents: totalCents ${JSON.stringify(totalCents)}`);
  if (!Number.isInteger(gallonsThousandths) || gallonsThousandths <= 0) throw new MoneyError(`pricePerGallonCents: gallons ${JSON.stringify(gallonsThousandths)}`);
  return roundCents((totalCents * 1000) / gallonsThousandths);
}

export interface FuelPeriodTotals {
  purchases: number;
  gallonsThousandths: number;
  totalCents: number;
}
export function sumFuel(rows: ReadonlyArray<{ gallonsThousandths: number; totalCents: number }>): FuelPeriodTotals {
  let gallonsThousandths = 0;
  let totalCents = 0;
  for (const r of rows) {
    if (!Number.isInteger(r.totalCents) || r.totalCents < 0 || !Number.isInteger(r.gallonsThousandths) || r.gallonsThousandths < 0) {
      throw new MoneyError("sumFuel: non-integer or negative row");
    }
    gallonsThousandths += r.gallonsThousandths;
    totalCents += r.totalCents;
  }
  return { purchases: rows.length, gallonsThousandths, totalCents };
}

/** Miles per gallon in HUNDREDTHS from an odometer span and the gallons bought
 *  inside it; null when either side is missing. Labelled "from odometer
 *  readings" wherever it renders — it is a period average, not a per-fill. */
export function mpgHundredths(milesSpan: number | null, gallonsThousandths: number): number | null {
  if (milesSpan === null || milesSpan <= 0 || gallonsThousandths <= 0) return null;
  return Math.round((milesSpan * 100 * 1000) / gallonsThousandths);
}
export function formatMpg(hundredths: number | null): string {
  return hundredths === null ? "—" : (hundredths / 100).toFixed(2);
}
