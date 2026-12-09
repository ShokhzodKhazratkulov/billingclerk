import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { stripTsComments } from "../../../tests/helpers/strip-ts-comments";

/**
 * C-40 / C-57 precondition (ARCH-SPEC-tree2 §8.6): src/lib/roadside/write.ts
 * is the ONLY module that mutates roadsideInspection/roadsideViolation — via
 * the Prisma delegates (every verb incl. Prisma 7's *AndReturn forms) OR via
 * raw SQL against either table. A second writer would skip the inspection
 * row lock (C-57), the server-derived rollup (C-2) and the transition table.
 * roadsideInspection.delete* appears NOWHERE, write.ts included (archive
 * only); raw DELETE/TRUNCATE of "RoadsideInspection" nowhere in product code.
 * The Prisma `data:` keys totalFineCents:/outOfService: on an inspection
 * write appear only in write.ts (§4.5 — R-2, the stored-derived-column
 * invitation).
 *
 * compliance-single-writer.test.ts shape. Comment-stripped (C-62); string
 * and template bodies kept so the raw-SQL scans read inside them.
 * *.db.test.ts fixtures (and the two RLS roadside suites) seed rows directly
 * by design — they prove DATABASE behaviour, not the write path.
 *
 * Falsified by adding `await tx.roadsideViolation.create({ data: {} as never })`
 * to src/app/api/safety/roadside/route.ts → red (and the lint selector fires
 * — both recorded); a `// tx.roadsideInspection.delete(` comment stays green.
 */
const REPO_ROOT = join(__dirname, "..", "..", "..");
const WRITER = "src/lib/roadside/write.ts";
const RLS_FIXTURE_FILES = new Set(["src/lib/rls-behavior-roadside.test.ts", "src/lib/rls-ddl-roadside.test.ts"]);
function isDbFixtureTest(rel: string): boolean {
  return rel.endsWith(".db.test.ts") || RLS_FIXTURE_FILES.has(rel);
}
function isTestFile(rel: string): boolean {
  return /\.test\.tsx?$/.test(rel);
}

const RECEIVER = "(roadsideInspection|roadsideViolation)";
const VERB = "((create|update)(Many)?(AndReturn)?|upsert|delete(Many)?)";
const DELEGATE_CALL = new RegExp(`\\b${RECEIVER}\\s*\\.\\s*${VERB}\\s*\\(`, "g");
const INSPECTION_DELETE_CALL = /\broadsideInspection\s*\.\s*(delete|deleteMany)\s*\(/g;
const RAW_WRITE_NONDESTRUCTIVE =
  /(INSERT\s+INTO|UPDATE(\s+ONLY)?|MERGE\s+INTO)\s+("?\w+"?\.)?"?Roadside(Inspection|Violation)"?\b/i;
const RAW_DESTRUCTIVE_INSPECTION =
  /(DELETE\s+FROM(\s+ONLY)?|TRUNCATE(\s+TABLE)?(\s+ONLY)?)\s+("?\w+"?\.)?"?RoadsideInspection"?\b/gi;
/** A Prisma `data: { … totalFineCents: | outOfService: … }` literal — the
 *  R-2 shape ("update({ data: { totalFineCents } }) to fix one row"). */
const ROLLUP_DATA_KEY = /data\s*:\s*\{[^}]*\b(totalFineCents|outOfService)\s*:/;

const stripComments = stripTsComments;

function sourceFiles(): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".next") continue;
        walk(full);
        continue;
      }
      if (/\.tsx?$/.test(entry.name)) files.push(full);
    }
  };
  walk(join(REPO_ROOT, "src"));
  return files;
}

function scan(filter: (rel: string) => boolean, find: (code: string) => string[]): string[] {
  const offenders: string[] = [];
  for (const file of sourceFiles()) {
    const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
    if (!filter(rel)) continue;
    const hits = find(stripComments(readFileSync(file, "utf8")));
    if (hits.length > 0) offenders.push(`${rel}: ${hits.join(", ")}`);
  }
  return offenders;
}

describe("RoadsideInspection/RoadsideViolation — single writer (C-40, C-57)", () => {
  it("(a) no delegate mutation outside write.ts and db fixtures", () => {
    expect(
      scan((rel) => rel !== WRITER && !isDbFixtureTest(rel), (code) => [...code.matchAll(DELEGATE_CALL)].map((m) => m[0]))
    ).toEqual([]);
  });

  it("(b) roadsideInspection.delete/deleteMany appears NOWHERE, write.ts included (archive-only)", () => {
    expect(
      scan((rel) => !isDbFixtureTest(rel), (code) => [...code.matchAll(INSPECTION_DELETE_CALL)].map((m) => m[0]))
    ).toEqual([]);
  });

  it("(c) no raw-SQL INSERT/UPDATE/MERGE against either table outside write.ts and db fixtures", () => {
    expect(
      scan((rel) => rel !== WRITER && !isDbFixtureTest(rel), (code) => (RAW_WRITE_NONDESTRUCTIVE.test(code) ? ["raw write"] : []))
    ).toEqual([]);
  });

  it("(d) no raw DELETE FROM / TRUNCATE against the inspection table in product code", () => {
    expect(
      scan((rel) => !isDbFixtureTest(rel), (code) => [...code.matchAll(RAW_DESTRUCTIVE_INSPECTION)].map((m) => m[0]))
    ).toEqual([]);
  });

  it("(e) the Prisma data: keys totalFineCents:/outOfService: are never written outside write.ts (§4.5, R-2)", () => {
    expect(
      scan((rel) => rel !== WRITER && !isTestFile(rel), (code) => (ROLLUP_DATA_KEY.test(code) ? ["rollup data key"] : []))
    ).toEqual([]);
    // Positive control: the (e) regex is not vacuous.
    // Built by concatenation so this file's own source never carries the
    // delegate shape scan (a) looks for.
    const fixture = ["tx.roadsideInspection", ".update({ where: { id }, data: { totalFineCents: 0 } })"].join("");
    expect(ROLLUP_DATA_KEY.test(fixture)).toBe(true);
    expect([...fixture.matchAll(DELEGATE_CALL)]).toHaveLength(1);
  });

  it("write.ts itself DOES call the delegates — the census stays non-empty (B-7)", () => {
    const code = stripComments(readFileSync(join(REPO_ROOT, WRITER), "utf8"));
    const verbs = [...code.matchAll(DELEGATE_CALL)].map((m) => m[0]);
    expect(verbs.length).toBeGreaterThan(3);
    expect(verbs.some((v) => /roadsideViolation\s*\.\s*deleteMany/.test(v))).toBe(true);
    expect([...code.matchAll(INSPECTION_DELETE_CALL)]).toHaveLength(0);
  });
});
