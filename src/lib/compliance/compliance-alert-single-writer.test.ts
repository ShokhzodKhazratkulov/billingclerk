import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * C-7 / C-87 precondition (spec §4.3 rule 3, §8.8): alert-marker.ts is the
 * ONLY module that calls
 * tx.complianceAlertSent.{create,createMany,update,updateMany,upsert,delete,deleteMany}.
 * A second writer would bypass the unique-index-is-the-arbiter discipline
 * (C-7) and could re-key the marker off docId (C-87's exact defect).
 *
 * Mirrors compliance-single-writer.test.ts's three-scan shape: the delegate
 * call scan, a raw-SQL INSERT/UPDATE scan, and a raw-SQL DELETE/TRUNCATE scan
 * (this table is never deleted from — no tombstone, no soft-delete, C-1 does
 * not apply). Comment-stripped source (C-62): a guard that matches its own
 * explaining comment protects nothing.
 */
const REPO_ROOT = join(__dirname, "..", "..", "..");
const ALLOWED_FILES = new Set(["src/lib/compliance/alert-marker.ts"]);

// The house naming convention is `.db.test.ts`, but the two RLS compliance
// suites predate/deviate from it (gated on RLS_APP_DATABASE_URL, not
// DATABASE_URL) while seeding rows the SAME way — compliance-single-writer.
// test.ts's own RLS_FIXTURE_FILES set names this exact pair for the same
// reason.
const RLS_FIXTURE_FILES = new Set([
  "src/lib/rls-behavior-compliance.test.ts",
  "src/lib/rls-ddl-compliance.test.ts",
]);
function isDbFixtureTest(rel: string): boolean {
  return rel.endsWith(".db.test.ts") || RLS_FIXTURE_FILES.has(rel);
}

// G4/L3-F4: Prisma 7's createManyAndReturn/updateManyAndReturn never matched
// the old enumerated list — falsify with `createManyAndReturn(` -> this
// regex (and the eslint selector mirroring it) must both catch it.
const MUTATING_VERB = /^((create|update)(Many)?(AndReturn)?|upsert|delete(Many)?)$/;
const RECEIVER = "complianceAlertSent";
const DELEGATE_CALL = new RegExp(
  `\\b${RECEIVER}\\s*\\.\\s*(${MUTATING_VERB.source.slice(1, -1)})\\s*\\(`,
  "g"
);
const RAW_WRITE = /(INSERT\s+INTO|UPDATE(\s+ONLY)?|MERGE\s+INTO|DELETE\s+FROM(\s+ONLY)?|TRUNCATE(\s+TABLE)?(\s+ONLY)?)\s+("?\w+"?\.)?"?ComplianceAlertSent"?\b/i;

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

describe("ComplianceAlertSent — single writer (C-7, C-87)", () => {
  it("no delegate call outside alert-marker.ts and db-fixture tests", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles()) {
      const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
      if (ALLOWED_FILES.has(rel)) continue;
      if (isDbFixtureTest(rel)) continue;
      const code = stripComments(readFileSync(file, "utf8"));
      const matches = [...code.matchAll(DELEGATE_CALL)];
      if (matches.length > 0) offenders.push(`${rel}: ${matches.map((m) => m[0]).join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });

  it("no raw-SQL write against ComplianceAlertSent outside alert-marker.ts and db-fixture tests", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles()) {
      const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
      if (ALLOWED_FILES.has(rel)) continue;
      if (isDbFixtureTest(rel)) continue;
      const code = stripComments(readFileSync(file, "utf8"));
      if (RAW_WRITE.test(code)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it("alert-marker.ts itself DOES call the delegate — the census stays non-empty (B-7)", () => {
    const code = stripComments(
      readFileSync(join(REPO_ROOT, "src/lib/compliance/alert-marker.ts"), "utf8")
    );
    expect([...code.matchAll(DELEGATE_CALL)].length).toBeGreaterThan(0);
  });

  it("G4/L3-F4: the verb regex catches Prisma 7's createManyAndReturn/updateManyAndReturn — the old enumerated list (create|createMany|update|updateMany|upsert|delete|deleteMany) missed both", () => {
    // Built via concatenation, not a literal template string: the exact
    // substring "complianceAlertSent.createManyAndReturn(" would otherwise
    // be flagged by THIS FILE's own "no delegate call outside alert-marker.ts"
    // scan below (regex-over-raw-source, C-62 shape).
    const createManyAndReturnCall = "tx." + RECEIVER + ".createManyAndReturn({ data: [] });";
    const updateManyAndReturnCall = "tx." + RECEIVER + ".updateManyAndReturn({ data: {} });";
    expect([...createManyAndReturnCall.matchAll(DELEGATE_CALL)].length).toBe(1);
    expect([...updateManyAndReturnCall.matchAll(DELEGATE_CALL)].length).toBe(1);
    const OLD_VERB = /^(create|createMany|update|updateMany|upsert|delete|deleteMany)$/;
    const OLD_DELEGATE_CALL = new RegExp(`\\b${RECEIVER}\\s*\\.\\s*(${OLD_VERB.source.slice(1, -1)})\\s*\\(`, "g");
    expect(
      [...createManyAndReturnCall.matchAll(OLD_DELEGATE_CALL)].length,
      "the OLD verb list must NOT catch this — proving the fix actually changed behaviour"
    ).toBe(0);
  });
});
