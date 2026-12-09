import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stripSqlComments } from "../sql-comment-strip";
import { ESCROW_CONTRIBUTION_SOURCE, ESCROW_RELEASE_SOURCE, ESCROW_STATUSES, ESCROW_TEXT_LIMITS, FUEL_CHARGEBACK_SOURCE, MAX_ESCROW_CENTS } from "./vocabulary";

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

describe("escrow vocabulary — LOCKSTEP with the DB CHECKs", () => {
  it("statuses, the money cap, text limits", () => {
    expect(new Set(inSet("DriverEscrowAccount_status_check"))).toEqual(new Set(ESCROW_STATUSES));
    const money = body("DriverEscrowAccount_money_check");
    for (const col of ["targetCents", "perSettlementCents", "pendingReleaseCents"]) {
      const m = new RegExp(`"${col}"\\s+BETWEEN\\s+\\d+\\s+AND\\s+(\\d+)`).exec(money);
      expect(m && Number(m[1]), col).toBe(MAX_ESCROW_CENTS);
    }
    const text = body("DriverEscrowAccount_text_check");
    expect(Number(/"pendingReleaseReason"\)\s+BETWEEN\s+1\s+AND\s+(\d+)/.exec(text)![1])).toBe(ESCROW_TEXT_LIMITS.reason);
    expect(Number(/"notes"\)\s+BETWEEN\s+1\s+AND\s+(\d+)/.exec(text)![1])).toBe(ESCROW_TEXT_LIMITS.notes);
  });
  it("the three Wave D source types are storable and shape-checked", () => {
    const sources = inSet("SettlementLine_sourceType_check");
    for (const s of [ESCROW_CONTRIBUTION_SOURCE, ESCROW_RELEASE_SOURCE, FUEL_CHARGEBACK_SOURCE]) expect(sources, s).toContain(s);
    expect(body("SettlementLine_escrow_release_shape_check")).toContain("'escrow-release'");
    expect(body("SettlementLine_wave_d_deduction_shape_check")).toContain("'fuel-chargeback'");
  });
});
