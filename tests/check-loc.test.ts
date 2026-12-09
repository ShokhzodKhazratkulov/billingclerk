import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ALLOWLIST, MAX_LOC } from "../scripts/check-loc.mjs";

const projectRoot = resolve(import.meta.dirname, "..");
const checker = resolve(projectRoot, "scripts/check-loc.mjs");

// Reuse a real allowlist entry so the fixture exercises the actual ratchet
// state the script ships with, instead of duplicating a second allowlist
// that could drift from scripts/check-loc.mjs's ALLOWLIST.
const [allowlistedPath, allowlistedPin] = Object.entries(ALLOWLIST)[0] as [
  string,
  number,
];

let tempDirectory = "";

function linesOf(count: number, prefix = "line"): string {
  return Array.from({ length: count }, (_, i) => `${prefix}${i}`).join("\n") + "\n";
}

function writeSourceFile(relPath: string, lineCount: number) {
  const absPath = join(tempDirectory, relPath);
  mkdirSync(dirname(absPath), { recursive: true });
  writeFileSync(absPath, linesOf(lineCount));
}

function gitCommitAll() {
  execFileSync("git", ["add", "-A"], { cwd: tempDirectory });
  execFileSync(
    "git",
    ["-c", "user.email=test@test.com", "-c", "user.name=test", "commit", "-q", "-m", "fixture"],
    { cwd: tempDirectory },
  );
}

function runChecker() {
  return spawnSync(process.execPath, [checker, "--root", tempDirectory], {
    encoding: "utf8",
  });
}

beforeEach(() => {
  tempDirectory = mkdtempSync(join(tmpdir(), "billingclerk-check-loc-"));
  execFileSync("git", ["init", "-q"], { cwd: tempDirectory });
});

afterEach(() => {
  rmSync(tempDirectory, { recursive: true, force: true });
});

describe("scripts/check-loc.mjs", () => {
  it("passes when every tracked file is under the ceiling", () => {
    writeSourceFile("src/lib/under.ts", MAX_LOC - 1);
    writeSourceFile("src/lib/at-limit.ts", MAX_LOC);
    gitCommitAll();

    const result = runChecker();

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("OK");
  });

  it("evaluates the resulting tree while a tracked source deletion is unstaged", () => {
    writeSourceFile("src/lib/retired.ts", MAX_LOC + 50);
    writeSourceFile("src/lib/remaining.ts", MAX_LOC);
    gitCommitAll();
    unlinkSync(join(tempDirectory, "src/lib/retired.ts"));

    const result = runChecker();

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("OK");
  });

  it("fails on a new, non-allowlisted file over the ceiling", () => {
    writeSourceFile("src/lib/under.ts", MAX_LOC - 1);
    writeSourceFile("src/lib/new-offender.ts", MAX_LOC + 50);
    gitCommitAll();

    const result = runChecker();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("src/lib/new-offender.ts");
    expect(result.stderr).toContain(`${MAX_LOC + 50} lines`);
    expect(result.stderr).toContain("Split the file");
  });

  it("fails when an allowlisted file grows past its pinned count", () => {
    writeSourceFile("src/lib/under.ts", MAX_LOC - 1);
    writeSourceFile(allowlistedPath, allowlistedPin + 10);
    gitCommitAll();

    const result = runChecker();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(allowlistedPath);
    expect(result.stderr).toContain(`${allowlistedPin + 10} lines`);
    expect(result.stderr).toContain("grew past its pinned ratchet count");
  });

  it("passes when an allowlisted file shrinks but stays above the ceiling", () => {
    writeSourceFile("src/lib/under.ts", MAX_LOC - 1);
    writeSourceFile(allowlistedPath, allowlistedPin - 5);
    gitCommitAll();

    const result = runChecker();

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("OK");
  });

  it("fails when an allowlisted file has shrunk to at-or-below the ceiling (stale entry)", () => {
    writeSourceFile("src/lib/under.ts", MAX_LOC - 1);
    writeSourceFile(allowlistedPath, MAX_LOC);
    gitCommitAll();

    const result = runChecker();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(allowlistedPath);
    expect(result.stderr).toContain("stale");
    expect(result.stderr).toContain("Remove its stale");
  });
});
