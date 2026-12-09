import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { stripTsComments } from "../../../tests/helpers/strip-ts-comments";

/** src/lib/fuel/write.ts is the ONLY product module that mutates fuelTransaction (delegates or raw SQL). */
const ROOT = join(__dirname, "..", "..", "..");
const WRITER = "src/lib/fuel/write.ts";
const DELEGATE = /\bfuelTransaction\s*\.\s*((create|update)(Many)?(AndReturn)?|upsert|delete(Many)?)\s*\(/;
const RAW = /(INSERT\s+INTO|UPDATE(\s+ONLY)?|DELETE\s+FROM(\s+ONLY)?|TRUNCATE(\s+TABLE)?)\s+("?\w+"?\.)?"?FuelTransaction"?\b/i;
function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) { const f = join(dir, e.name); if (e.isDirectory()) walk(f, out); else if (/\.tsx?$/.test(e.name)) out.push(f); }
  return out;
}
describe("fuel ledger — single writer", () => {
  it("no product module outside write.ts writes FuelTransaction", () => {
    const offenders = walk(join(ROOT, "src")).map((f) => relative(ROOT, f).split("\\").join("/"))
      .filter((rel) => rel !== WRITER && !/\.test\.tsx?$/.test(rel))
      .filter((rel) => { const t = stripTsComments(readFileSync(join(ROOT, rel), "utf8")); return DELEGATE.test(t) || RAW.test(t); });
    expect(offenders).toEqual([]);
  });
});
