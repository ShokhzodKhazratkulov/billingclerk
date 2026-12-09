import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stripSqlComments } from "../sql-comment-strip";
import { DA_RESULTS, DA_SUBSTANCES, DA_TEST_TYPES, DA_TEXT_LIMITS } from "./vocabulary";

/** LOCKSTEP (C-24) between src/lib/drug-alcohol/vocabulary.ts and the register's CHECKs. */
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

describe("drug & alcohol vocabulary — LOCKSTEP with the DB CHECKs", () => {
  it("test types, substances, results", () => {
    expect(new Set(inSet("DrugAlcoholTest_testType_check"))).toEqual(new Set(DA_TEST_TYPES));
    expect(new Set(inSet("DrugAlcoholTest_substance_check"))).toEqual(new Set(DA_SUBSTANCES));
    expect(new Set(inSet("DrugAlcoholTest_result_check"))).toEqual(new Set(DA_RESULTS));
  });
  it("text limits on both tables", () => {
    const test = body("DrugAlcoholTest_text_check");
    expect(limit(test, "ccfNumber")).toBe(DA_TEXT_LIMITS.ccfNumber);
    expect(limit(test, "collectionSite")).toBe(DA_TEXT_LIMITS.collectionSite);
    expect(limit(test, "mroName")).toBe(DA_TEXT_LIMITS.mroName);
    expect(limit(test, "notes")).toBe(DA_TEXT_LIMITS.notes);
    expect(limit(test, "voidReason")).toBe(DA_TEXT_LIMITS.voidReason);
    const pool = body("DrugAlcoholPoolMembership_text_check");
    expect(limit(pool, "consortiumName")).toBe(DA_TEXT_LIMITS.consortiumName);
    expect(limit(pool, "removalReason")).toBe(DA_TEXT_LIMITS.removalReason);
    expect(limit(pool, "notes")).toBe(DA_TEXT_LIMITS.notes);
  });
  it("Pending ⇔ resultOn IS NULL is a DB rule, not only a schema refine", () => {
    expect(body("DrugAlcoholTest_result_date_check")).toMatch(/\("result" = 'Pending'\) = \("resultOn" IS NULL\)/);
  });
});
