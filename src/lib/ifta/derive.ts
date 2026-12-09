/**
 * IFTA worksheet arithmetic (Wave D) — PURE, ZERO-SERVER-IMPORT.
 *
 *   fleet MPG (hundredths) = total entered miles ÷ total motor-fuel gallons
 *   taxable gallons(J)     = miles(J) ÷ fleet MPG
 *   net gallons(J)         = taxable(J) − purchased(J)   (+ owed, − credit)
 *
 * Gallons are integer THOUSANDTHS throughout (the fuel ledger's unit); miles
 * are whole. No tax rate, no dollars: a worksheet, not a filing. Every
 * division is guarded — a quarter with miles but no fuel (or the reverse)
 * yields a null MPG and a worksheet that says so rather than a fabricated
 * taxable figure.
 */
import { IFTA_NON_MEMBERS, isJurisdiction } from "@/lib/fuel/jurisdictions";
import type { QuarterKey } from "./vocabulary";

export interface QuarterRange { from: string; to: string }
export function quarterRange(q: QuarterKey): QuarterRange {
  const year = Number(q.slice(0, 4));
  const n = Number(q.slice(6)) as 1 | 2 | 3 | 4;
  const startMonth = (n - 1) * 3;
  const from = `${year}-${String(startMonth + 1).padStart(2, "0")}-01`;
  const lastDay = new Date(Date.UTC(year, startMonth + 3, 0)).getUTCDate();
  return { from, to: `${year}-${String(startMonth + 3).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}` };
}
export function quarterOf(d: Date): QuarterKey {
  return `${d.getUTCFullYear()}-Q${(Math.floor(d.getUTCMonth() / 3) + 1) as 1 | 2 | 3 | 4}`;
}
export function previousQuarter(q: QuarterKey): QuarterKey {
  const year = Number(q.slice(0, 4));
  const n = Number(q.slice(6));
  return n === 1 ? `${year - 1}-Q4` : `${year}-Q${(n - 1) as 1 | 2 | 3}`;
}
export function recentQuarters(count: number, now: Date = new Date()): QuarterKey[] {
  const out: QuarterKey[] = [];
  let q = quarterOf(now);
  for (let i = 0; i < count; i += 1) { out.push(q); q = previousQuarter(q); }
  return out;
}

export interface MilesInput { truckId: string; jurisdiction: string; totalMiles: number }
export interface FuelInput { truckId: string; jurisdiction: string; gallonsThousandths: number }

export interface WorksheetRow {
  jurisdiction: string;
  member: boolean;
  totalMiles: number;
  purchasedGallonsThousandths: number;
  taxableGallonsThousandths: number | null;
  netGallonsThousandths: number | null;
}
export interface Worksheet {
  quarter: QuarterKey;
  range: QuarterRange;
  totalMiles: number;
  totalGallonsThousandths: number;
  fleetMpgHundredths: number | null;
  rows: WorksheetRow[];
  /** Trucks that bought fuel in the quarter but have no mileage entries — the number that is missing. */
  trucksWithoutMiles: string[];
  /** Trucks with mileage entries but no fuel purchases. */
  trucksWithoutFuel: string[];
}

function assertMiles(v: number): void { if (!Number.isSafeInteger(v) || v < 0) throw new Error(`ifta: miles must be a non-negative integer, got ${v}`); }
function assertThousandths(v: number): void { if (!Number.isSafeInteger(v) || v < 0) throw new Error(`ifta: gallons (thousandths) must be a non-negative integer, got ${v}`); }

export function buildWorksheet(quarter: QuarterKey, miles: readonly MilesInput[], fuel: readonly FuelInput[]): Worksheet {
  const milesBy = new Map<string, number>();
  const fuelBy = new Map<string, number>();
  const milesTrucks = new Set<string>();
  const fuelTrucks = new Set<string>();
  let totalMiles = 0;
  let totalGallons = 0;
  for (const m of miles) { assertMiles(m.totalMiles); milesBy.set(m.jurisdiction, (milesBy.get(m.jurisdiction) ?? 0) + m.totalMiles); totalMiles += m.totalMiles; milesTrucks.add(m.truckId); }
  for (const f of fuel) { assertThousandths(f.gallonsThousandths); fuelBy.set(f.jurisdiction, (fuelBy.get(f.jurisdiction) ?? 0) + f.gallonsThousandths); totalGallons += f.gallonsThousandths; fuelTrucks.add(f.truckId); }
  const mpg = totalMiles > 0 && totalGallons > 0 ? Math.round((totalMiles * 100_000) / totalGallons) : null; // hundredths of MPG
  const jurisdictions = [...new Set([...milesBy.keys(), ...fuelBy.keys()])].sort();
  const rows: WorksheetRow[] = jurisdictions.map((j) => {
    const m = milesBy.get(j) ?? 0;
    const p = fuelBy.get(j) ?? 0;
    // taxable thousandths = miles ÷ (mpgHundredths/100) × 1000 = miles × 100 000 ÷ mpgHundredths
    const taxable = mpg === null ? null : Math.round((m * 100_000) / mpg);
    return { jurisdiction: j, member: isJurisdiction(j) && !IFTA_NON_MEMBERS.has(j), totalMiles: m, purchasedGallonsThousandths: p, taxableGallonsThousandths: taxable, netGallonsThousandths: taxable === null ? null : taxable - p };
  });
  return {
    quarter, range: quarterRange(quarter), totalMiles, totalGallonsThousandths: totalGallons, fleetMpgHundredths: mpg, rows,
    trucksWithoutMiles: [...fuelTrucks].filter((t) => !milesTrucks.has(t)).sort(),
    trucksWithoutFuel: [...milesTrucks].filter((t) => !fuelTrucks.has(t)).sort(),
  };
}

/** Signed thousandths as "1,234.567" with a leading − for a credit. */
export function formatSignedGallons(thousandths: number | null): string {
  if (thousandths === null) return "—";
  const abs = (Math.abs(thousandths) / 1000).toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  return `${thousandths < 0 ? "−" : ""}${abs}`;
}
