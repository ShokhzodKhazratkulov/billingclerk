import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stripSqlComments } from "../sql-comment-strip";
import {
  MAX_ENGINE_HOURS, MAX_INTERVAL_DAYS, MAX_INTERVAL_MILES, MAX_ODOMETER_MILES, MAX_QUANTITY_HUNDREDTHS, MAX_UNIT_CENTS, SCHEDULE_TEXT_LIMITS,
  WORK_ORDER_LINE_KINDS, WORK_ORDER_STATUSES, WORK_ORDER_TEXT_LIMITS, formatWorkOrderNumber,
} from "./vocabulary";

/**
 * LOCKSTEP (C-24) between src/lib/maintenance/vocabulary.ts and the CHECK
 * constraints of the work-orders migration — the roadside-lockstep.test.ts
 * resolver: the LATEST migration that DEFINES each constraint is read, never
 * a hardcoded path, so a widening migration is picked up with zero edit.
 * Falsified by adding "OnHold" to WORK_ORDER_STATUSES → red.
 */
const MIGRATIONS_DIR = join(process.cwd(), "prisma/migrations");

function latestDefiningMigration(constraintName: string): string {
  const folders = readdirSync(MIGRATIONS_DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  let found: string | null = null;
  for (const folder of folders) {
    let sql: string;
    try { sql = readFileSync(join(MIGRATIONS_DIR, folder, "migration.sql"), "utf8"); } catch { continue; }
    if (new RegExp(`CONSTRAINT\\s+"${constraintName}"[\\s\\S]{0,40}?CHECK`).test(sql)) found = sql;
  }
  if (!found) throw new Error(`No migration defines ${constraintName}`);
  return found;
}
function constraintBody(constraintName: string): string {
  const stripped = stripSqlComments(latestDefiningMigration(constraintName));
  let start = stripped.lastIndexOf(`ADD CONSTRAINT "${constraintName}"`);
  if (start === -1) start = stripped.lastIndexOf(`CONSTRAINT "${constraintName}"`);
  expect(start).toBeGreaterThan(-1);
  return stripped.slice(start, stripped.indexOf(";", start));
}
function inSet(constraintName: string): string[] {
  const m = /\bIN\s*\(([^)]*)\)/.exec(constraintBody(constraintName));
  expect(m, constraintName).not.toBeNull();
  return Array.from(m![1].matchAll(/'([^']*)'/g)).map((x) => x[1]);
}
function between(body: string, column: string): [number, number] {
  const m = new RegExp(`"${column}"\\s+BETWEEN\\s+(\\d+)\\s+AND\\s+(\\d+)`).exec(body);
  expect(m, column).not.toBeNull();
  return [Number(m![1]), Number(m![2])];
}

describe("maintenance vocabulary — LOCKSTEP with the DB CHECKs (C-24)", () => {
  it("WorkOrder_status_check equals WORK_ORDER_STATUSES", () => {
    expect(new Set(inSet("WorkOrder_status_check"))).toEqual(new Set(WORK_ORDER_STATUSES));
  });
  it("WorkOrderLine_kind_check equals WORK_ORDER_LINE_KINDS", () => {
    expect(new Set(inSet("WorkOrderLine_kind_check"))).toEqual(new Set(WORK_ORDER_LINE_KINDS));
  });
  it("numeric caps match", () => {
    expect(between(constraintBody("WorkOrderLine_quantity_check"), "quantityHundredths")).toEqual([1, MAX_QUANTITY_HUNDREDTHS]);
    expect(between(constraintBody("WorkOrderLine_unitCents_check"), "unitCents")).toEqual([0, MAX_UNIT_CENTS]);
    expect(between(constraintBody("WorkOrder_odometer_check"), "odometerAtOpen")).toEqual([0, MAX_ODOMETER_MILES]);
    expect(between(constraintBody("WorkOrder_engineHours_check"), "engineHoursAtClose")).toEqual([0, MAX_ENGINE_HOURS]);
  });
  it("text limits match", () => {
    const body = constraintBody("WorkOrder_text_check");
    const limit = (col: string) => Number(new RegExp(`"${col}"\\)\\s+BETWEEN\\s+1\\s+AND\\s+(\\d+)`).exec(body)![1]);
    expect(limit("summary")).toBe(WORK_ORDER_TEXT_LIMITS.summary);
    expect(limit("vendorName")).toBe(WORK_ORDER_TEXT_LIMITS.vendorName);
    expect(limit("vendorInvoiceNumber")).toBe(WORK_ORDER_TEXT_LIMITS.vendorInvoiceNumber);
    expect(limit("notes")).toBe(WORK_ORDER_TEXT_LIMITS.notes);
    expect(limit("voidReason")).toBe(WORK_ORDER_TEXT_LIMITS.voidReason);
    const lineBody = constraintBody("WorkOrderLine_text_check");
    expect(Number(/"description"\)\s+BETWEEN\s+1\s+AND\s+(\d+)/.exec(lineBody)![1])).toBe(WORK_ORDER_TEXT_LIMITS.lineDescription);
  });
  it("the number pattern accepts what the formatter mints", () => {
    const body = constraintBody("WorkOrder_number_check");
    const m = /~\s*'([^']+)'/.exec(body);
    expect(m).not.toBeNull();
    expect(new RegExp(m![1]).test(formatWorkOrderNumber(1))).toBe(true);
    expect(new RegExp(m![1]).test("WO-1")).toBe(false);
  });
  it("MaintenanceSchedule ranges and text limits match (FLT-4′)", () => {
    const ranges = constraintBody("MaintenanceSchedule_ranges_check");
    expect(between(ranges, "intervalMiles")).toEqual([1, MAX_INTERVAL_MILES]);
    expect(between(ranges, "intervalDays")).toEqual([1, MAX_INTERVAL_DAYS]);
    expect(between(ranges, "lastServiceOdometer")).toEqual([0, MAX_ODOMETER_MILES]);
    const text = constraintBody("MaintenanceSchedule_text_check");
    expect(Number(/"label"\)\s+BETWEEN\s+1\s+AND\s+(\d+)/.exec(text)![1])).toBe(SCHEDULE_TEXT_LIMITS.label);
    expect(Number(/"notes"\)\s+BETWEEN\s+1\s+AND\s+(\d+)/.exec(text)![1])).toBe(SCHEDULE_TEXT_LIMITS.notes);
  });
});
