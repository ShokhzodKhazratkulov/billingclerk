/**
 * A minimal RFC-4180 CSV reader + the column-mapping step for fuel imports
 * (C-16: NO vendor format is imagined here — the operator maps the columns
 * of whatever their card provider exported, sees the parsed preview, and
 * only then commits; the server re-validates every row through zod). Runs
 * in the browser for the preview and on the server for the commit.
 * ZERO-SERVER-IMPORT: money.ts, date-utils, ./derive, ./vocabulary.
 */
import { MoneyError, toCentsStrict } from "@/lib/money";
import { parseDateDayStrict, toDayStringUTC } from "@/lib/date-utils";
import { isJurisdiction } from "./jurisdictions";
import { parseGallonsToThousandths } from "./derive";
import { FUEL_PRODUCTS, MAX_IMPORT_ROWS, type FuelImportDateFormat, type FuelProduct } from "./vocabulary";

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.startsWith("﻿") ? text.slice(1) : text;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === ",") { row.push(cell); cell = ""; continue; }
    if (ch === "\r") continue;
    if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; continue; }
    cell += ch;
  }
  if (cell !== "" || row.length > 0) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** Which source column (by index) feeds each ledger field. -1 / undefined = not mapped. */
export interface FuelColumnMapping {
  purchasedOn: number;
  gallons: number;
  total: number;
  jurisdiction: number;
  unitNumber: number;
  driverName?: number;
  vendorName?: number;
  location?: number;
  odometer?: number;
  cardRef?: number;
  receiptRef?: number;
  productType?: number;
}
export interface FuelImportOptions {
  hasHeader: boolean;
  dateFormat: FuelImportDateFormat;
  /** Applied when the file has no product column. */
  defaultProduct: FuelProduct;
}

export interface MappedFuelRow {
  rowNumber: number;
  purchasedOn: string;
  gallonsThousandths: number;
  totalCents: number;
  jurisdiction: string;
  unitNumber: string;
  driverName: string | null;
  vendorName: string | null;
  location: string | null;
  odometer: number | null;
  cardRef: string | null;
  receiptRef: string | null;
  productType: FuelProduct;
}
export interface MappedFuelError { rowNumber: number; field: string; message: string }

export function parseImportDate(raw: string, format: FuelImportDateFormat): string | null {
  const t = raw.trim();
  if (format === "YYYY-MM-DD") return parseDateDayStrict(t.slice(0, 10)) ? t.slice(0, 10) : null;
  const m = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/.exec(t);
  if (!m) return null;
  const [, a, b, rawYear] = m;
  const y = rawYear.length === 2 ? `20${rawYear}` : rawYear;
  const [month, day] = format === "DD/MM/YYYY" ? [b, a] : [a, b];
  const iso = `${y}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const parsed = parseDateDayStrict(iso);
  return parsed ? toDayStringUTC(parsed) : null;
}

function cell(row: string[], index: number | undefined): string | null {
  if (index === undefined || index < 0) return null;
  const v = (row[index] ?? "").trim();
  return v === "" ? null : v;
}

function productFrom(raw: string | null, fallback: FuelProduct): FuelProduct | null {
  if (!raw) return fallback;
  const k = raw.toLowerCase();
  if (k.includes("def") || k.includes("exhaust")) return "DEF";
  if (k.includes("dies") || k.includes("dsl") || k.includes("ulsd")) return "Diesel";
  if (k.includes("gas") || k.includes("unl") || k.includes("regular")) return "Gasoline";
  const exact = FUEL_PRODUCTS.find((p) => p.toLowerCase() === k);
  return exact ?? "Other";
}

export function mapFuelRows(
  rows: string[][],
  mapping: FuelColumnMapping,
  options: FuelImportOptions
): { rows: MappedFuelRow[]; errors: MappedFuelError[]; truncated: boolean } {
  const body = options.hasHeader ? rows.slice(1) : rows;
  const truncated = body.length > MAX_IMPORT_ROWS;
  const out: MappedFuelRow[] = [];
  const errors: MappedFuelError[] = [];
  body.slice(0, MAX_IMPORT_ROWS).forEach((row, i) => {
    const rowNumber = i + (options.hasHeader ? 2 : 1);
    const fail = (field: string, message: string) => errors.push({ rowNumber, field, message });
    const purchasedOn = parseImportDate(cell(row, mapping.purchasedOn) ?? "", options.dateFormat);
    if (!purchasedOn) fail("purchasedOn", "Unreadable date");
    const gallonsThousandths = parseGallonsToThousandths(cell(row, mapping.gallons));
    if (gallonsThousandths === null) fail("gallons", "Gallons must be a positive number with up to 3 decimals");
    let totalCents: number | null = null;
    try {
      totalCents = toCentsStrict(cell(row, mapping.total));
      if (totalCents <= 0) fail("total", "Total must be a positive dollar amount");
    } catch (e) {
      fail("total", e instanceof MoneyError ? "Unreadable dollar amount" : String(e));
    }
    const jurisdiction = (cell(row, mapping.jurisdiction) ?? "").toUpperCase();
    if (!isJurisdiction(jurisdiction)) fail("jurisdiction", "Use a two-letter state/province code");
    const unitNumber = cell(row, mapping.unitNumber);
    if (!unitNumber) fail("unitNumber", "Unit number is required");
    const odometerRaw = cell(row, mapping.odometer);
    const odometer = odometerRaw === null ? null : Number(odometerRaw.replace(/,/g, ""));
    if (odometer !== null && (!Number.isInteger(odometer) || odometer < 0)) fail("odometer", "Odometer must be a whole number");
    const productType = productFrom(cell(row, mapping.productType), options.defaultProduct);
    if (!productType) fail("productType", "Unknown product");
    if (purchasedOn && gallonsThousandths !== null && totalCents !== null && totalCents > 0 && isJurisdiction(jurisdiction) && unitNumber && productType && (odometer === null || Number.isInteger(odometer))) {
      out.push({
        rowNumber, purchasedOn, gallonsThousandths, totalCents, jurisdiction, unitNumber,
        driverName: cell(row, mapping.driverName), vendorName: cell(row, mapping.vendorName), location: cell(row, mapping.location),
        odometer, cardRef: cell(row, mapping.cardRef), receiptRef: cell(row, mapping.receiptRef), productType,
      });
    }
  });
  return { rows: out, errors, truncated };
}

/** Best-effort header → field guess for the mapping UI's first render (the
 *  operator confirms every column; nothing is committed on a guess). */
export function guessMapping(header: string[]): Partial<FuelColumnMapping> {
  const find = (...needles: string[]) => {
    const i = header.findIndex((h) => { const k = h.toLowerCase().replace(/[^a-z0-9]/g, ""); return needles.some((n) => k.includes(n)); });
    return i === -1 ? undefined : i;
  };
  return {
    purchasedOn: find("transactiondate", "date"),
    gallons: find("gallon", "qty", "quantity", "units"),
    total: find("totalamount", "amount", "total", "cost"),
    jurisdiction: find("state", "province", "jurisdiction"),
    unitNumber: find("unit", "truck", "vehicle"),
    driverName: find("driver"),
    vendorName: find("merchant", "vendor", "location name", "station", "truckstop"),
    location: find("city", "location"),
    odometer: find("odometer", "odo", "mileage"),
    cardRef: find("card"),
    receiptRef: find("receipt", "invoice", "ticket", "transactionid", "reference"),
    productType: find("product", "fuel type", "item"),
  };
}
