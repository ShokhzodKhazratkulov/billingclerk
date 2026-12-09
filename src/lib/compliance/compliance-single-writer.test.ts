import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * C-40 / C-57 precondition: write.ts is the ONLY module that calls
 * complianceDoc.{create,createMany,update,updateMany,upsert,delete,deleteMany}
 * or the complianceDocVersion equivalents. A second writer would take the
 * three locks (slot -> outgoing version -> incoming version, C-57) in
 * whatever order its author happened to pick, and would skip the consent gate
 * (C-2) and the docClass copy the parent FK relies on.
 *
 * E2/L1-F4/L3-F4: the delegate-call scan alone is blind to raw SQL — the
 * exact idiom write.ts's own STEP 4 slot mint uses (`tx.$executeRaw`INSERT
 * INTO "ComplianceDoc" ...``). A second writer copying that idiom (or a raw
 * DELETE/TRUNCATE bypassing the archive-only rule, even inside write.ts
 * itself) would pass the delegate-only scan. Two additional scans below close
 * both gaps.
 *
 * Comment-stripped source scan (C-62): a guard that matches its own
 * explaining comment protects nothing. Comments are stripped; string/template
 * literal BODIES are deliberately left intact (the raw-SQL scans need to read
 * inside them).
 */
const REPO_ROOT = join(__dirname, "..", "..", "..");
const ALLOWED_FILES = new Set([
  "src/lib/compliance/write.ts",
  // Test fixtures are allowed to seed/exercise the tables directly — they are
  // not product write paths.
]);

// E2: db-fixture tests seed/mutate rows via raw SQL by design (proving DATABASE
// behavior — RLS, constraints — independent of any app code), not exercising
// the write path. `.db.test.ts` is the house naming convention; the two RLS
// compliance suites predate/deviate from that suffix (gated on
// RLS_APP_DATABASE_URL, not DATABASE_URL) but are the SAME kind of fixture —
// named explicitly rather than widening the suffix match.
const RLS_FIXTURE_FILES = new Set([
  "src/lib/rls-behavior-compliance.test.ts",
  "src/lib/rls-ddl-compliance.test.ts",
  // This behavior fixture must seed a ComplianceDocVersion so it can prove
  // AccidentPoliceReport rows obey the same tenant boundary as Accident.
  // Naming the exact test keeps the product-source writer census closed.
  "src/lib/rls-behavior-accidents.test.ts",
]);
function isDbFixtureTest(rel: string): boolean {
  return rel.endsWith(".db.test.ts") || RLS_FIXTURE_FILES.has(rel);
}

const MUTATING_VERB = /^(create|createMany|update|updateMany|upsert|delete|deleteMany)$/;
const RECEIVER = "(complianceDoc|complianceDocVersion)";
// \s* around the dot: a prettier-broken multiline `complianceDoc\n  .create(`
// must still be caught (E2/L3-F4).
const DELEGATE_CALL = new RegExp(
  `\\b${RECEIVER}\\s*\\.\\s*(${MUTATING_VERB.source.slice(1, -1)})\\s*\\(`,
  "g"
);
const DELETE_CALL = new RegExp(`\\b${RECEIVER}\\s*\\.\\s*(delete|deleteMany)\\s*\\(`, "g");
// Raw-SQL scans, run over comment-stripped (but NOT string-blanked) source —
// the whole point is to read INSIDE the tagged template bodies.
// R2/test-honesty F5: the original two patterns missed schema-qualified
// (`"public"."ComplianceDoc"`), `UPDATE ONLY`, and Postgres 15+ `MERGE INTO`
// forms — a second writer copying a pgAdmin-generated statement is
// schema-qualified by default. `("?\w+"?\.)?` optionally consumes ONE
// schema-qualifier segment before the table name.
const RAW_WRITE_NONDESTRUCTIVE =
  /(INSERT\s+INTO|UPDATE(\s+ONLY)?|MERGE\s+INTO)\s+("?\w+"?\.)?"?ComplianceDoc(Version)?"?\b/i;
const RAW_DESTRUCTIVE =
  /(DELETE\s+FROM(\s+ONLY)?|TRUNCATE(\s+TABLE)?(\s+ONLY)?)\s+("?\w+"?\.)?"?ComplianceDoc(Version)?"?\b/gi;

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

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
      if (!/\.tsx?$/.test(entry.name)) continue;
      files.push(full);
    }
  };
  walk(join(REPO_ROOT, "src"));
  return files;
}

describe("ComplianceDoc/ComplianceDocVersion — single writer (C-40, C-57)", () => {
  it("no delegate call outside write.ts and its own fixtures", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles()) {
      const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
      if (ALLOWED_FILES.has(rel)) continue;
      // *.db.test.ts fixtures are allowed to seed rows directly via Prisma —
      // they are asserting DATABASE behavior, not exercising the app's write
      // path, and duplicating write.ts's transaction inside a fixture would
      // defeat the point of several of these tests (e.g. proving the RESTRICT
      // FK independent of any app code).
      if (rel.endsWith(".db.test.ts")) continue;
      const code = stripComments(readFileSync(file, "utf8"));
      const matches = [...code.matchAll(DELEGATE_CALL)];
      if (matches.length > 0) {
        offenders.push(`${rel}: ${matches.map((m) => m[0]).join(", ")}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("no delete/deleteMany on either delegate ANYWHERE, including write.ts (archive-only, F-1/§2 RLS trio comment)", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles()) {
      const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
      if (isDbFixtureTest(rel)) continue; // db tests may exercise RESTRICT via raw SQL setup, never delete via the delegate
      const code = stripComments(readFileSync(file, "utf8"));
      const matches = [...code.matchAll(DELETE_CALL)];
      if (matches.length > 0) offenders.push(`${rel}: ${matches.map((m) => m[0]).join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });

  it("no raw-SQL INSERT/UPDATE against ComplianceDoc(Version) outside write.ts and db tests — a second writer must not copy write.ts's own raw-SQL idiom (E2/L3-F4)", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles()) {
      const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
      if (ALLOWED_FILES.has(rel)) continue; // write.ts's slot-mint INSERT is the one legitimate raw writer
      if (isDbFixtureTest(rel)) continue; // db-test fixtures seed via raw SQL by design
      const code = stripComments(readFileSync(file, "utf8"));
      if (RAW_WRITE_NONDESTRUCTIVE.test(code)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it("no raw-SQL DELETE/TRUNCATE against ComplianceDoc(Version) ANYWHERE, including write.ts (archive-only, L1-F4)", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles()) {
      const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
      if (isDbFixtureTest(rel)) continue;
      const code = stripComments(readFileSync(file, "utf8"));
      const matches = [...code.matchAll(RAW_DESTRUCTIVE)];
      if (matches.length > 0) offenders.push(`${rel}: ${matches.map((m) => m[0]).join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });

  it("write.ts itself DOES call the delegate — the census stays non-empty (B-7: a scan finding nothing everywhere proves nothing)", () => {
    const code = stripComments(
      readFileSync(join(REPO_ROOT, "src/lib/compliance/write.ts"), "utf8")
    );
    const matches = [...code.matchAll(DELEGATE_CALL)];
    expect(matches.length).toBeGreaterThan(0);
  });

  it("write.ts itself DOES use the raw-SQL INSERT idiom for the slot mint — the raw-SQL census also stays non-empty", () => {
    const code = stripComments(
      readFileSync(join(REPO_ROOT, "src/lib/compliance/write.ts"), "utf8")
    );
    expect(RAW_WRITE_NONDESTRUCTIVE.test(code)).toBe(true);
  });
});
