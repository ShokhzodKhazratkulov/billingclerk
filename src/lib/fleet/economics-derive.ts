/**
 * Per-unit economics (FLT-5, Wave D) — the PURE fold. ZERO server imports:
 * the client reuses the period presets and the per-mile formatter.
 *
 * ONE attribution gate for revenue, miles and driver pay: `Load.truckId`,
 * the equipment snapshot trip release stamps (trips/release.ts) or a
 * dispatcher sets by hand. A delivered load with no truck lands in the
 * **Unattributed** bucket — a required output, never rolled onto the only
 * truck (PLAN §7 "refuse the KPI tab until attribution is honest"; REF 297
 * observed QuickManage doing exactly that). Fuel and maintenance already
 * name their unit. Trailers carry cost only: a load's revenue is credited
 * to its truck once, never split or doubled onto the trailer.
 *
 * Money is integer cents throughout; per-mile ratios round through
 * money.ts (roundSignedCents — a negative margin per mile must round away
 * from zero like every other loss). Nothing here is stored.
 */
import { addDaysUTC, firstDayOfMonthUTC, lastDayOfMonthUTC, previousMonthUTC, startOfDayUTC, toDayStringUTC } from "@/lib/date-utils";
import { mpgHundredths } from "@/lib/fuel/derive";
import { invoiceFaceValueCents, MoneyError, roundSignedCents, type Cents } from "@/lib/money";
import type { FleetUnitKind } from "./validation";

export const PERIOD_PRESETS = ["this-month", "last-month", "quarter", "ytd", "12-months"] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];
export const PERIOD_PRESET_LABELS: Record<PeriodPreset, string> = {
  "this-month": "This month",
  "last-month": "Last month",
  quarter: "This quarter",
  ytd: "Year to date",
  "12-months": "Last 12 months",
};
/** The widest window one request may ask for (ratio noise past that is not a report). */
export const MAX_PERIOD_DAYS = 400;

export interface DayRange { from: string; to: string }

/** Inclusive UTC day range for a preset; `to` is always today. */
export function resolvePeriod(preset: PeriodPreset, now: Date = new Date()): DayRange {
  const today = startOfDayUTC(now);
  const to = toDayStringUTC(today);
  switch (preset) {
    case "this-month": return { from: toDayStringUTC(firstDayOfMonthUTC(today)), to };
    case "last-month": {
      const prev = previousMonthUTC(today);
      return { from: toDayStringUTC(prev), to: toDayStringUTC(lastDayOfMonthUTC(prev)) };
    }
    case "quarter": {
      const q = Math.floor(today.getUTCMonth() / 3) * 3;
      return { from: toDayStringUTC(new Date(Date.UTC(today.getUTCFullYear(), q, 1))), to };
    }
    case "ytd": return { from: toDayStringUTC(new Date(Date.UTC(today.getUTCFullYear(), 0, 1))), to };
    case "12-months": return { from: toDayStringUTC(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 11, 1))), to };
  }
}

/** Whole days in an inclusive day range (from === to → 1). */
export function periodDays(range: DayRange): number {
  const from = new Date(`${range.from}T00:00:00.000Z`);
  const to = new Date(`${range.to}T00:00:00.000Z`);
  return Math.round((addDaysUTC(to, 1).getTime() - from.getTime()) / 86_400_000);
}

/** Integer cents per mile (signed, half-up away from zero); null without miles. */
export function perMileCents(cents: Cents, miles: number): Cents | null {
  if (!Number.isSafeInteger(cents)) throw new MoneyError(`perMileCents: cents must be integer, got ${cents}`);
  if (!Number.isInteger(miles) || miles <= 0) return null;
  return roundSignedCents(cents / miles);
}

export function formatPerMile(cents: Cents | null): string {
  if (cents === null) return "—";
  const abs = (Math.abs(cents) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
  return `${cents < 0 ? "−" : ""}${abs}/mi`;
}

/* ------------------------------------------------------------------ fold */

export interface EconomicsLoadInput {
  id: string;
  truckId: string | null;
  distanceMiles: number | null;
  /** null = the load has no Financials row yet (no rate entered). */
  financials: { grossRate: number; invoiceAccessorialCents: number; driverPay: number } | null;
}
export interface EconomicsFuelInput { truckId: string; totalCents: number; gallonsThousandths: number; productType: string }
export interface EconomicsWorkOrderInput { truckId: string | null; trailerId: string | null; totalCents: number }
export interface EconomicsUnitInput {
  kind: FleetUnitKind;
  id: string;
  unitNumber: string;
  description: string;
  archivedAt: string | null;
  /** Odometer span inside the window (fuel/read.ts odometerSpan); trucks only. */
  milesSpan: number | null;
  readingsCount: number;
}

/** The money-and-miles cell every row (unit, Unattributed, totals) shares. */
export interface EconomicsCell {
  loads: number;
  loadsWithMiles: number;
  loadsWithoutRate: number;
  miles: number;
  revenueCents: Cents;
  driverPayCents: Cents;
  fuelCents: Cents;
  gallonsThousandths: number;
  maintenanceCents: Cents;
  /** revenue − driver pay − fuel − maintenance (signed). */
  marginCents: Cents;
  rpmCents: Cents | null;
  cpmCents: Cents | null;
}
export interface UnitEconomicsRow extends EconomicsCell {
  kind: FleetUnitKind;
  id: string;
  unitNumber: string;
  description: string;
  archivedAt: string | null;
  milesSpan: number | null;
  readingsCount: number;
  mpgHundredths: number | null;
}
export interface FleetEconomics {
  range: DayRange;
  units: UnitEconomicsRow[];
  /** Delivered loads whose truck is unknown — reported, never re-homed. */
  unattributed: EconomicsCell;
  totals: EconomicsCell;
}

const MOTOR_FUEL = new Set(["Diesel", "Gasoline"]);

function emptyCell(): EconomicsCell {
  return { loads: 0, loadsWithMiles: 0, loadsWithoutRate: 0, miles: 0, revenueCents: 0, driverPayCents: 0, fuelCents: 0, gallonsThousandths: 0, maintenanceCents: 0, marginCents: 0, rpmCents: null, cpmCents: null };
}
function addLoad(cell: EconomicsCell, load: EconomicsLoadInput): void {
  cell.loads += 1;
  if (load.distanceMiles !== null && load.distanceMiles > 0) { cell.loadsWithMiles += 1; cell.miles += load.distanceMiles; }
  if (load.financials === null) { cell.loadsWithoutRate += 1; return; }
  cell.revenueCents += invoiceFaceValueCents(load.financials.grossRate, load.financials.invoiceAccessorialCents);
  if (!Number.isSafeInteger(load.financials.driverPay) || load.financials.driverPay < 0) throw new MoneyError(`economics: driverPay on load ${load.id} is not non-negative integer cents`);
  cell.driverPayCents += load.financials.driverPay;
}
function addCents(field: "fuelCents" | "maintenanceCents", cell: EconomicsCell, cents: number, what: string): void {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new MoneyError(`economics: ${what} is not non-negative integer cents (${cents})`);
  cell[field] += cents;
}
function finish(cell: EconomicsCell): EconomicsCell {
  const cost = cell.driverPayCents + cell.fuelCents + cell.maintenanceCents;
  cell.marginCents = cell.revenueCents - cost;
  if (!Number.isSafeInteger(cell.marginCents)) throw new MoneyError("economics: margin exceeds safe integer cents");
  cell.rpmCents = perMileCents(cell.revenueCents, cell.miles);
  cell.cpmCents = perMileCents(cost, cell.miles);
  return cell;
}
function sumInto(total: EconomicsCell, part: EconomicsCell): void {
  total.loads += part.loads; total.loadsWithMiles += part.loadsWithMiles; total.loadsWithoutRate += part.loadsWithoutRate; total.miles += part.miles;
  total.revenueCents += part.revenueCents; total.driverPayCents += part.driverPayCents; total.fuelCents += part.fuelCents;
  total.gallonsThousandths += part.gallonsThousandths; total.maintenanceCents += part.maintenanceCents;
}

export function foldEconomics(input: {
  range: DayRange;
  units: EconomicsUnitInput[];
  loads: EconomicsLoadInput[];
  fuel: EconomicsFuelInput[];
  workOrders: EconomicsWorkOrderInput[];
}): FleetEconomics {
  const cells = new Map<string, EconomicsCell>();
  const key = (kind: FleetUnitKind, id: string) => `${kind}:${id}`;
  for (const u of input.units) cells.set(key(u.kind, u.id), emptyCell());
  const unattributed = emptyCell();

  for (const load of input.loads) {
    const cell = load.truckId === null ? undefined : cells.get(key("truck", load.truckId));
    addLoad(cell ?? unattributed, load);
  }
  for (const f of input.fuel) {
    const cell = cells.get(key("truck", f.truckId));
    if (!cell) continue; // a receipt on a truck outside the requested set (per-unit view)
    addCents("fuelCents", cell, f.totalCents, "fuel total");
    if (MOTOR_FUEL.has(f.productType)) cell.gallonsThousandths += f.gallonsThousandths;
  }
  for (const wo of input.workOrders) {
    const cell = wo.truckId !== null ? cells.get(key("truck", wo.truckId)) : wo.trailerId !== null ? cells.get(key("trailer", wo.trailerId)) : undefined;
    if (cell) addCents("maintenanceCents", cell, wo.totalCents, "work order total");
  }

  const totals = emptyCell();
  const units: UnitEconomicsRow[] = [];
  for (const u of input.units) {
    const cell = finish(cells.get(key(u.kind, u.id))!);
    sumInto(totals, cell);
    units.push({ ...cell, kind: u.kind, id: u.id, unitNumber: u.unitNumber, description: u.description, archivedAt: u.archivedAt, milesSpan: u.milesSpan, readingsCount: u.readingsCount, mpgHundredths: u.kind === "truck" ? mpgHundredths(u.milesSpan, cell.gallonsThousandths) : null });
  }
  finish(unattributed);
  sumInto(totals, unattributed);
  finish(totals);
  // Revenue first; on a tie trucks ahead of trailers, then unit number.
  units.sort((a, b) => b.revenueCents - a.revenueCents || a.kind.localeCompare(b.kind) * -1 || a.unitNumber.localeCompare(b.unitNumber));
  return { range: input.range, units, unattributed, totals };
}

/** Whether a row has anything to show (drives the "retired units with activity" filter). */
export function hasActivity(cell: EconomicsCell): boolean {
  return cell.loads > 0 || cell.fuelCents > 0 || cell.maintenanceCents > 0 || cell.gallonsThousandths > 0;
}
