import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stripSqlComments } from "../sql-comment-strip";
import { JURISDICTION_PATTERN } from "../fuel/vocabulary";
import { IFTA_TEXT_LIMITS, MAX_QUARTER_MILES, QUARTER_PATTERN } from "./vocabulary";

/** LOCKSTEP (C-24) between src/lib/ifta/vocabulary.ts and IftaMileageEntry's CHECKs. */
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
const pattern = (name: string) => /~\s*'([^']+)'/.exec(body(name))![1];

describe("ifta vocabulary — LOCKSTEP with the DB CHECKs", () => {
  it("quarter and jurisdiction patterns", () => {
    expect(pattern("IftaMileageEntry_quarter_check")).toBe(QUARTER_PATTERN.source);
    expect(pattern("IftaMileageEntry_jurisdiction_check")).toBe(JURISDICTION_PATTERN.source);
  });
  it("miles cap and source limit", () => {
    const m = /"totalMiles"\s+BETWEEN\s+(\d+)\s+AND\s+(\d+)/.exec(body("IftaMileageEntry_miles_check"))!;
    expect([Number(m[1]), Number(m[2])]).toEqual([0, MAX_QUARTER_MILES]);
    const t = /"source"\)\s+BETWEEN\s+1\s+AND\s+(\d+)/.exec(body("IftaMileageEntry_text_check"))!;
    expect(Number(t[1])).toBe(IFTA_TEXT_LIMITS.source);
  });
  it("the RLS trio and the (org, truck, quarter, jurisdiction) key are in the migration", () => {
    const sql = readFileSync(join(DIR, "20260907190000_ifta_mileage", "migration.sql"), "utf8");
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/FORCE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/CREATE POLICY tenant_isolation ON public\."IftaMileageEntry"/);
    expect(sql).toMatch(/CREATE UNIQUE INDEX "IftaMileageEntry_orgId_truckId_quarter_jurisdiction_key"/);
  });
});
