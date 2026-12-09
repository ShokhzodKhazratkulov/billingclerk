import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripTsComments } from "../../../tests/helpers/strip-ts-comments";

/**
 * SAF-6's C-17/C-40/C-57 guard: one Accident aggregate writer, no product raw
 * SQL mutation, and no accidental mobile surface. The delegate scan removes
 * comments and literal bodies (C-62); the raw-SQL/mobile scans keep literal
 * bodies because that is precisely where SQL and fetch paths live.
 */
const REPO_ROOT = join(__dirname, "..", "..", "..");
const WRITER = "src/lib/accidents/write.ts";
const SEED = "src/lib/accidents/seed-cargo-claim.ts";
const MUTATING_VERB = "((create|update)(Many)?(AndReturn)?|upsert|delete(Many)?)";
const DELEGATE_WRITE = new RegExp(
  `\\b(?:accidentPoliceReport|accident)\\s*\\.\\s*${MUTATING_VERB}\\s*\\(`,
  "g"
);
const REPORT_DELEGATE_WRITE = new RegExp(
  `\\baccidentPoliceReport\\s*\\.\\s*${MUTATING_VERB}\\s*\\(`,
  "g"
);
const RAW_WRITE =
  /(INSERT\s+INTO|UPDATE(\s+ONLY)?|DELETE\s+FROM(\s+ONLY)?|TRUNCATE(\s+TABLE)?(\s+ONLY)?|MERGE\s+INTO)\s+(?:ONLY\s+)?(?:(?:"[^"]+"|[A-Za-z_]\w*)\.)?"?Accident(?:PoliceReport)?"?\b/gi;

function stripCommentsAndStrings(source: string): string {
  const out = source.split("");
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      out[i] = " ";
      i += 1;
      while (i < source.length) {
        if (source[i] === "\\") {
          out[i] = " ";
          i += 1;
          if (i < source.length && source[i] !== "\n") out[i] = " ";
          i += 1;
          continue;
        }
        if (source[i] !== "\n") out[i] = " ";
        const closes = source[i] === quote;
        i += 1;
        if (closes) break;
      }
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") out[i++] = " ";
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? source.length : end + 2;
      while (i < stop) {
        if (source[i] !== "\n") out[i] = " ";
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return out.join("");
}

function trackedFiles(...pathspecs: string[]): string[] {
  return execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", ...pathspecs],
    { cwd: REPO_ROOT, encoding: "utf8" }
  )
    .split("\0")
    .filter(Boolean);
}

function isDbFixture(rel: string): boolean {
  return rel.endsWith(".db.test.ts") || rel.includes("/rls-");
}

describe("Accident — single writer and no mobile surface (C-17, C-40, C-57)", () => {
  const srcFiles = trackedFiles("src/**/*.ts", "src/**/*.tsx");

  it("the census sees both the tree and the sanctioned writer", () => {
    expect(srcFiles.length).toBeGreaterThan(100);
    expect(srcFiles).toContain(WRITER);
  });

  it("Accident aggregate delegate mutations appear only in write.ts (DB fixtures excepted)", () => {
    const offenders: string[] = [];
    for (const rel of srcFiles) {
      if (rel === WRITER || isDbFixture(rel)) continue;
      const code = stripCommentsAndStrings(readFileSync(join(REPO_ROOT, rel), "utf8"));
      const hits = [...code.matchAll(DELEGATE_WRITE)].map((match) => match[0]);
      if (hits.length > 0) offenders.push(`${rel}: ${hits.join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });

  it("write.ts itself mutates both aggregate delegates, so the guard is non-vacuous", () => {
    const code = stripCommentsAndStrings(readFileSync(join(REPO_ROOT, WRITER), "utf8"));
    expect([...code.matchAll(DELEGATE_WRITE)].length).toBeGreaterThan(0);
    expect(code).toMatch(/\baccident\s*\.\s*(?:create|update)\s*\(/);
    expect(code).toMatch(/\baccidentPoliceReport\s*\.\s*create\s*\(/);
  });

  it("AccidentPoliceReport history stays append-only even inside the sanctioned writer", () => {
    const offenders: string[] = [];
    let reportCreates = 0;
    for (const rel of srcFiles) {
      if (isDbFixture(rel)) continue;
      const code = stripCommentsAndStrings(readFileSync(join(REPO_ROOT, rel), "utf8"));
      const hits = [...code.matchAll(REPORT_DELEGATE_WRITE)].map((match) =>
        match[0].replace(/\s/g, "")
      );
      reportCreates += hits.filter((hit) => hit === "accidentPoliceReport.create(").length;
      const nonAppend = hits.filter(
        (hit) => hit !== "accidentPoliceReport.create("
      );
      if (nonAppend.length > 0) offenders.push(`${rel}: ${nonAppend.join(", ")}`);
    }
    expect(reportCreates).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });

  it('no product file performs raw INSERT/UPDATE/DELETE/TRUNCATE/MERGE on the Accident aggregate', () => {
    const offenders: string[] = [];
    for (const rel of srcFiles) {
      if (isDbFixture(rel) || rel.includes("/e2e/")) continue;
      const code = stripTsComments(readFileSync(join(REPO_ROOT, rel), "utf8"));
      const hits = [...code.matchAll(RAW_WRITE)].map((match) => match[0]);
      if (hits.length > 0) offenders.push(`${rel}: ${hits.join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });

  it.each([
    "INSERT " + 'INTO ONLY public."AccidentPoliceReport" (id) VALUES (\'x\')',
    "UP" + 'DATE ONLY "public"."Accident" SET "version" = 1',
    "DELETE " + 'FROM ONLY "tenant-schema"."AccidentPoliceReport"',
    "MERGE " + 'INTO ONLY public."Accident" USING source ON false',
  ])("recognizes guarded raw-SQL shape: %s", (sql) => {
    expect([...sql.matchAll(RAW_WRITE)]).toHaveLength(1);
  });

  it("seed-cargo-claim routes every Accident mutation through write.ts", () => {
    const code = stripCommentsAndStrings(readFileSync(join(REPO_ROOT, SEED), "utf8"));
    expect([...code.matchAll(DELEGATE_WRITE)]).toEqual([]);
    expect(code).toMatch(/bumpAccidentVersion/);
  });

  it("mobile code contains neither the deferred API path nor an Accident delegate", () => {
    const mobileFiles = trackedFiles(
      "apps/mobile/src/**/*.ts",
      "apps/mobile/src/**/*.tsx",
      "src/app/api/mobile/**/*.ts",
      "src/app/api/mobile/**/*.tsx"
    );
    const offenders: string[] = [];
    for (const rel of mobileFiles) {
      const code = stripTsComments(readFileSync(join(REPO_ROOT, rel), "utf8"));
      if (/\/api\/safety\/accidents|\b(?:accidentPoliceReport|accident)\s*\./.test(code)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it("the eslint speed bump is present in every override array except the writer's own exemption", () => {
    const config = readFileSync(join(REPO_ROOT, "eslint.config.mjs"), "utf8");
    const arrays = config
      .split('"no-restricted-syntax": [')
      .slice(1)
      .map((tail) => tail.slice(0, tail.indexOf("],")));
    // The property, not the instance count (C-62): every single-writer slice
    // adds its own exemption array, and each of those must still carry the
    // accident ban. Only src/lib/accidents/write.ts's array may omit it.
    expect(arrays.length).toBeGreaterThanOrEqual(13);
    expect(
      arrays.filter((array) => array.includes("NO_DIRECT_ACCIDENT_WRITE"))
    ).toHaveLength(arrays.length - 1);
    expect(
      arrays.filter((array) =>
        array.includes("NO_NON_APPEND_ACCIDENT_REPORT_WRITE")
      )
    ).toHaveLength(1);
    expect(config).toContain(
      "CallExpression[callee.object.property.name=/^(accident|accidentPoliceReport)$/][callee.property.name=/^((create|update)(Many)?(AndReturn)?|upsert|delete(Many)?)$/]"
    );
    expect(config).toContain(
      "CallExpression[callee.object.property.name='accidentPoliceReport'][callee.property.name=/^((update)(Many)?(AndReturn)?|upsert|delete(Many)?|createMany(AndReturn)?)$/]"
    );
  });
});
