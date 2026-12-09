import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The F-10 seam (spec §4.4 rule 4, §7(d), §8.13): nothing under
 * src/lib/claims/, src/lib/pdf/claim-*, src/app/api/claims/,
 * src/components/claims/ imports settlement assembly / settlement /
 * settlement-kinds / settlement-policy or anything under
 * src/app/api/settlements/; and settlement-assembly.ts imports nothing
 * under src/lib/claims/. The D-1 ruling ("this tree writes Load.claimCents
 * nowhere; assembly reads stay byte-identical") is only as strong as this
 * wall: one import in either direction is how a claim approval becomes a
 * proposed driver deduction (§12.1).
 *
 * Comment-stripped specifier scan (C-62).
 */
const REPO_ROOT = join(__dirname, "..", "..", "..");
const CLAIM_SIDE = [/^src\/lib\/claims\//, /^src\/lib\/pdf\/claim-/, /^src\/app\/api\/claims\//, /^src\/components\/claims\//];
const FORBIDDEN_FROM_CLAIMS = [
  /^@\/lib\/settlement-assembly$/,
  /^@\/lib\/settlement$/,
  /^@\/lib\/settlement-kinds$/,
  /^@\/lib\/settlement-policy$/,
  /^@\/app\/api\/settlements\//,
  /(^|\/)settlement-assembly$/,
  /(^|\/)settlement-kinds$/,
  /(^|\/)settlement-policy$/,
  /(^|\/)settlements\//,
];

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}
function specifiers(source: string): string[] {
  const out: string[] = [];
  const re = /(?:from|import)[ \t]*\(?[ \t]*["']([^"']+)["']/g;
  let m: RegExpExecArray | null;
  const code = stripComments(source);
  while ((m = re.exec(code))) out.push(m[1]);
  return out;
}
function tracked(): string[] {
  return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "src/**/*.ts", "src/**/*.tsx"], { cwd: REPO_ROOT, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
}

describe("claims ↔ settlements import wall (F-10 seam, D-1)", () => {
  const files = tracked();
  const claimFiles = files.filter((rel) => CLAIM_SIDE.some((re) => re.test(rel)));

  it("the claim side exists (the census is non-empty)", () => {
    expect(claimFiles.length).toBeGreaterThan(5);
  });

  it("no claim-side module imports settlement assembly / settlement / settlement-kinds / settlement-policy / api/settlements", () => {
    const offenders: string[] = [];
    for (const rel of claimFiles) {
      for (const spec of specifiers(readFileSync(join(REPO_ROOT, rel), "utf8"))) {
        if (FORBIDDEN_FROM_CLAIMS.some((re) => re.test(spec))) offenders.push(`${rel} imports "${spec}"`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("settlement-assembly.ts (and its api routes) import nothing under src/lib/claims/", () => {
    const offenders: string[] = [];
    const settlementSide = files.filter((rel) => rel === "src/lib/settlement-assembly.ts" || rel.startsWith("src/app/api/settlements/"));
    expect(settlementSide).toContain("src/lib/settlement-assembly.ts");
    for (const rel of settlementSide) {
      for (const spec of specifiers(readFileSync(join(REPO_ROOT, rel), "utf8"))) {
        if (/^@\/lib\/claims\//.test(spec) || /(^|\/)claims\//.test(spec)) offenders.push(`${rel} imports "${spec}"`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
