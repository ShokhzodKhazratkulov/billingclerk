import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stripSqlComments } from "../sql-comment-strip";
import { COVERAGE_KINDS, INSURANCE_TEXT_LIMITS, MAX_INSURANCE_CENTS } from "./vocabulary";

/** LOCKSTEP (C-24) between src/lib/insurance/vocabulary.ts and the register's CHECKs. */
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
const limit = (text: string, col: string) => Number(new RegExp(`"${col}"\\)\\s+BETWEEN\\s+1\\s+AND\\s+(\\d+)`).exec(text)![1]);

describe("insurance vocabulary — LOCKSTEP with the DB CHECKs", () => {
  it("coverage kinds", () => {
    expect(new Set(inSet("InsurancePolicy_coverageKind_check"))).toEqual(new Set(COVERAGE_KINDS));
  });
  it("every money column is capped at MAX_INSURANCE_CENTS", () => {
    const money = body("InsurancePolicy_money_check");
    for (const col of ["limitCents", "aggregateLimitCents", "deductibleCents", "premiumCents"]) {
      const m = new RegExp(`"${col}"\\s+BETWEEN\\s+0\\s+AND\\s+(\\d+)`).exec(money);
      expect(m && Number(m[1]), col).toBe(MAX_INSURANCE_CENTS);
    }
  });
  it("text limits", () => {
    const text = body("InsurancePolicy_text_check");
    expect(limit(text, "insurerName")).toBe(INSURANCE_TEXT_LIMITS.insurerName);
    expect(limit(text, "policyNumber")).toBe(INSURANCE_TEXT_LIMITS.policyNumber);
    expect(limit(text, "agentName")).toBe(INSURANCE_TEXT_LIMITS.agentName);
    expect(limit(text, "agentPhone")).toBe(INSURANCE_TEXT_LIMITS.agentPhone);
    expect(limit(text, "agentEmail")).toBe(INSURANCE_TEXT_LIMITS.agentEmail);
    expect(limit(text, "cancellationReason")).toBe(INSURANCE_TEXT_LIMITS.cancellationReason);
    expect(limit(text, "notes")).toBe(INSURANCE_TEXT_LIMITS.notes);
  });
});
