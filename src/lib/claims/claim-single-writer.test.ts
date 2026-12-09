import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * C-40 / C-57 precondition (spec §4.4 rule 5, §8.9): claim.ts is the ONLY
 * module that calls `claim.{create,update,upsert,delete,…}`; claim-evidence.ts
 * the only one for `claimDamageLink.*`; claim-costs.ts the only one for
 * `claimCost.*`. A second writer would take the §5.0 locks in whatever order
 * its author picked (ABBA with a concurrent void), skip the transition table
 * (C-2), the C-30 snapshot and the idempotent number.
 *
 * Over `git ls-files src/**\/*.ts src/**\/*.tsx` (untracked scratch cannot
 * hide; a new writer must be committed to be scanned, and the scan runs on
 * every commit). Copies compliance-single-writer.test.ts's delegate scan,
 * its raw-SQL scans (schema-qualified / UPDATE ONLY / MERGE forms) and its
 * comment-stripped-but-string-preserving reading (C-62).
 *
 * `delete`/`deleteMany` are banned on `claim` and `claimCost` EVERYWHERE
 * (void only); `claimDamageLink.deleteMany` is allowed in claim-evidence.ts
 * only (an unlink is a correction, not history).
 */
const REPO_ROOT = join(__dirname, "..", "..", "..");

const WRITERS: Record<string, string> = {
  claim: "src/lib/claims/claim.ts",
  claimDamageLink: "src/lib/claims/claim-evidence.ts",
  claimCost: "src/lib/claims/claim-costs.ts",
};
const TABLES: Record<string, string> = {
  claim: "Claim",
  claimDamageLink: "ClaimDamageLink",
  claimCost: "ClaimCost",
};
/** Test-only fixture module (coordinator addendum 2 — the shared signed-
 *  inspection + claim seed reused by tree 3). Seeds rows directly to prove
 *  DATABASE behaviour, exactly like a *.db.test.ts, and is imported by
 *  nothing outside db tests / rls-*claims* tests. */
const FIXTURE_FILES = new Set(["src/lib/claims/claim-db-fixtures.ts"]);
const RLS_FIXTURE_FILES = new Set(["src/lib/rls-ddl-claims.test.ts", "src/lib/rls-behavior-claims.test.ts"]);

function isDbFixture(rel: string): boolean {
  return rel.endsWith(".db.test.ts") || RLS_FIXTURE_FILES.has(rel) || FIXTURE_FILES.has(rel);
}

const MUTATING_VERB = "(?:create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)";
function delegateCall(receiver: string): RegExp {
  return new RegExp(`\\b${receiver}\\s*\\.\\s*(${MUTATING_VERB})\\s*\\(`, "g");
}
function deleteCall(receiver: string): RegExp {
  return new RegExp(`\\b${receiver}\\s*\\.\\s*(delete|deleteMany)\\s*\\(`, "g");
}
function rawWrite(table: string): RegExp {
  return new RegExp(`(INSERT\\s+INTO|UPDATE(\\s+ONLY)?|MERGE\\s+INTO)\\s+("?\\w+"?\\.)?"?${table}"?\\b`, "i");
}
function rawDestructive(table: string): RegExp {
  return new RegExp(`(DELETE\\s+FROM(\\s+ONLY)?|TRUNCATE(\\s+TABLE)?(\\s+ONLY)?)\\s+("?\\w+"?\\.)?"?${table}"?\\b`, "gi");
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function trackedSourceFiles(): string[] {
  return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "src/**/*.ts", "src/**/*.tsx"], { cwd: REPO_ROOT, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
}

describe("Claim / ClaimDamageLink / ClaimCost — single writer (C-40, C-57)", () => {
  const files = trackedSourceFiles();
  const sources = new Map(files.map((rel) => [rel, stripComments(readFileSync(join(REPO_ROOT, rel), "utf8"))]));

  it("the census is non-empty — the scan sees the repo (B-7)", () => {
    expect(files.length).toBeGreaterThan(100);
    expect(sources.has("src/lib/claims/claim.ts")).toBe(true);
  });

  for (const [receiver, writer] of Object.entries(WRITERS)) {
    it(`${receiver}.* delegate writes appear ONLY in ${writer} (db fixtures excepted)`, () => {
      const offenders: string[] = [];
      for (const [rel, code] of sources) {
        if (rel === writer || isDbFixture(rel)) continue;
        const matches = [...code.matchAll(delegateCall(receiver))];
        if (matches.length > 0) offenders.push(`${rel}: ${matches.map((m) => m[0]).join(", ")}`);
      }
      expect(offenders).toEqual([]);
    });

    it(`${writer} itself DOES call ${receiver}.* — the census stays non-empty`, () => {
      expect([...sources.get(writer)!.matchAll(delegateCall(receiver))].length).toBeGreaterThan(0);
    });

    it(`no raw-SQL INSERT/UPDATE against "${TABLES[receiver]}" outside the three writers and db fixtures`, () => {
      const offenders: string[] = [];
      for (const [rel, code] of sources) {
        if (Object.values(WRITERS).includes(rel) || isDbFixture(rel)) continue;
        if (rawWrite(TABLES[receiver]).test(code)) offenders.push(rel);
      }
      expect(offenders).toEqual([]);
    });
  }

  it("no delete/deleteMany on claim or claimCost ANYWHERE (void only), including the writers", () => {
    const offenders: string[] = [];
    for (const [rel, code] of sources) {
      if (isDbFixture(rel)) continue;
      for (const receiver of ["claim", "claimCost"]) {
        const matches = [...code.matchAll(deleteCall(receiver))];
        if (matches.length > 0) offenders.push(`${rel}: ${matches.map((m) => m[0]).join(", ")}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("claimDamageLink.deleteMany appears ONLY in claim-evidence.ts (an unlink is a correction, not history)", () => {
    const offenders: string[] = [];
    for (const [rel, code] of sources) {
      if (rel === WRITERS.claimDamageLink || isDbFixture(rel)) continue;
      const matches = [...code.matchAll(deleteCall("claimDamageLink"))];
      if (matches.length > 0) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it('no raw-SQL DELETE/TRUNCATE against "Claim" or "ClaimCost" ANYWHERE, including the writers', () => {
    const offenders: string[] = [];
    for (const [rel, code] of sources) {
      if (isDbFixture(rel)) continue;
      for (const table of ["Claim", "ClaimCost"]) {
        const matches = [...code.matchAll(rawDestructive(table))];
        if (matches.length > 0) offenders.push(`${rel}: ${matches.map((m) => m[0]).join(", ")}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
