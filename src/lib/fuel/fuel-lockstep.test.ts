import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stripSqlComments } from "../sql-comment-strip";
import { FUEL_PRODUCTS, FUEL_SOURCES, FUEL_TEXT_LIMITS, JURISDICTION_PATTERN, MAX_FUEL_ODOMETER, MAX_FUEL_TOTAL_CENTS, MAX_GALLONS_THOUSANDTHS } from "./vocabulary";

/** LOCKSTEP (C-24) between src/lib/fuel/vocabulary.ts and the fuel ledger's CHECKs. */
const DIR = join(process.cwd(), "prisma/migrations");
function body(name: string): string {
  let found: string | null = null;
  for (const f of readdirSync(DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    let sql: string;
    try { sql = readFileSync(join(DIR, f, "migration.sql"), "utf8"); } catch { continue; }
    if (new RegExp(`CONSTRAINT\\s+"${name}"[\\s\\S]{0,40}?CHECK`).test(sql)) found = sql;
  }
  if (!found) throw new Error(`No migration defines ${name}`);
  const s = stripSqlComments(found);
  let start = s.lastIndexOf(`ADD CONSTRAINT "${name}"`);
  if (start === -1) start = s.lastIndexOf(`CONSTRAINT "${name}"`);
  return s.slice(start, s.indexOf(";", start));
}
const inSet = (name: string) => Array.from(/\bIN\s*\(([^)]*)\)/.exec(body(name))![1].matchAll(/'([^']*)'/g)).map((m) => m[1]);
const between = (b: string, col: string) => { const m = new RegExp(`"${col}"\\s+BETWEEN\\s+(\\d+)\\s+AND\\s+(\\d+)`).exec(b)!; return [Number(m[1]), Number(m[2])]; };

describe("fuel vocabulary — LOCKSTEP with the DB CHECKs", () => {
  it("products, sources, jurisdiction pattern", () => {
    expect(new Set(inSet("FuelTransaction_product_check"))).toEqual(new Set(FUEL_PRODUCTS));
    expect(new Set(inSet("FuelTransaction_source_check"))).toEqual(new Set(FUEL_SOURCES));
    const m = /~\s*'([^']+)'/.exec(body("FuelTransaction_jurisdiction_check"))!;
    expect(m[1]).toBe(JURISDICTION_PATTERN.source);
  });
  it("numeric caps and text limits", () => {
    expect(between(body("FuelTransaction_gallons_check"), "gallonsThousandths")).toEqual([1, MAX_GALLONS_THOUSANDTHS]);
    expect(between(body("FuelTransaction_total_check"), "totalCents")).toEqual([0, MAX_FUEL_TOTAL_CENTS]);
    expect(between(body("FuelTransaction_odometer_check"), "odometer")).toEqual([0, MAX_FUEL_ODOMETER]);
    const text = body("FuelTransaction_text_check");
    const limit = (col: string) => Number(new RegExp(`"${col}"\\)\\s+BETWEEN\\s+1\\s+AND\\s+(\\d+)`).exec(text)![1]);
    expect(limit("vendorName")).toBe(FUEL_TEXT_LIMITS.vendorName);
    expect(limit("location")).toBe(FUEL_TEXT_LIMITS.location);
    expect(limit("cardRef")).toBe(FUEL_TEXT_LIMITS.cardRef);
    expect(limit("receiptRef")).toBe(FUEL_TEXT_LIMITS.receiptRef);
    expect(limit("notes")).toBe(FUEL_TEXT_LIMITS.notes);
    expect(limit("importFileName")).toBe(FUEL_TEXT_LIMITS.fileName);
  });
});
