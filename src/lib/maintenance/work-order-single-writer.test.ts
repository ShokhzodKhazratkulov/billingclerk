import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { stripTsComments } from "../../../tests/helpers/strip-ts-comments";

/**
 * C-40 / C-57 precondition: src/lib/maintenance/write.ts is the ONLY module
 * that mutates workOrder/workOrderLine — via the Prisma delegates (every verb
 * incl. the *AndReturn forms) or raw SQL against either table. A second
 * writer would skip the order row lock, the server-derived total and the
 * transition table. The Prisma `data:` key totalCents: on a work-order write
 * appears only in write.ts. *.db.test.ts fixtures seed rows directly by
 * design. Falsified by adding `await tx.workOrder.update({...})` to any
 * route → red (and the lint selector fires).
 */
const REPO_ROOT = join(__dirname, "..", "..", "..");
const WRITER = "src/lib/maintenance/write.ts";
const DELEGATE_CALL = /\b(workOrder|workOrderLine)\s*\.\s*((create|update)(Many)?(AndReturn)?|upsert|delete(Many)?)\s*\(/g;
const RAW_WRITE = /(INSERT\s+INTO|UPDATE(\s+ONLY)?|DELETE\s+FROM(\s+ONLY)?|TRUNCATE(\s+TABLE)?)\s+("?\w+"?\.)?"?WorkOrder(Line)?"?\b/i;
const TOTAL_DATA_KEY = /data\s*:\s*\{[^}]*\btotalCents\s*:/;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("work orders — single writer (C-40/C-57)", () => {
  const files = walk(join(REPO_ROOT, "src")).map((f) => relative(REPO_ROOT, f).split("\\").join("/"));
  it("no product module outside write.ts calls a workOrder/workOrderLine delegate mutation or raw SQL write", () => {
    const offenders: string[] = [];
    for (const rel of files) {
      if (rel === WRITER || /\.test\.tsx?$/.test(rel)) continue;
      const text = stripTsComments(readFileSync(join(REPO_ROOT, rel), "utf8"));
      if (DELEGATE_CALL.test(text) || RAW_WRITE.test(text)) offenders.push(rel);
      DELEGATE_CALL.lastIndex = 0;
    }
    expect(offenders).toEqual([]);
  });
  it("the writer itself writes totalCents ONLY through recomputeTotal (one data: literal) plus the create", () => {
    const text = stripTsComments(readFileSync(join(REPO_ROOT, WRITER), "utf8"));
    const hits = text.match(new RegExp(TOTAL_DATA_KEY.source, "g")) ?? [];
    expect(hits.length).toBeLessThanOrEqual(2);
    for (const rel of files) {
      if (rel === WRITER || /\.test\.tsx?$/.test(rel)) continue;
      const other = stripTsComments(readFileSync(join(REPO_ROOT, rel), "utf8"));
      if (/\bworkOrder\b/.test(other) && TOTAL_DATA_KEY.test(other)) expect.fail(`${rel} writes totalCents`);
    }
  });
});
