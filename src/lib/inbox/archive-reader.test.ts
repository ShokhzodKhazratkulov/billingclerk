import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * R13's central promise, asserted at the SOURCE: `archive-reader.ts` contains
 * NO mutation call. The archive it reads had INSERT/UPDATE/DELETE revoked from
 * the app role at the database (R11 migration), so a mutation here would be
 * dead code today — but "dead today" is not the same guarantee as "cannot ever
 * exist", and a reader that grew a write is exactly the kind of change that
 * compiles, passes every OTHER test, and quietly reopens a door the migration
 * closed. This is the guard that makes the absence enforceable rather than a
 * comment somebody trusts.
 *
 * Comments are stripped first (Guard-must-read-code: a guard that only matches
 * its own explaining prose protects nothing).
 */
describe("archive-reader.ts contains no mutation call", () => {
  it("has zero .create/.update/.delete/.upsert/.createMany/.updateMany/.deleteMany/$executeRaw tokens", () => {
    const path = resolve(__dirname, "archive-reader.ts");
    const text = readFileSync(path, "utf8");
    const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

    const offenders = [
      /\.create(Many)?\s*\(/,
      /\.update(Many)?\s*\(/,
      /\.delete(Many)?\s*\(/,
      /\.upsert\s*\(/,
      /\$executeRaw/,
    ].filter((pattern) => pattern.test(code));

    expect(
      offenders.map((p) => p.source),
      `archive-reader.ts contains a mutation call: ${offenders.map((p) => p.source).join(", ")}`
    ).toEqual([]);
  });

  it("imports only findMany-shaped Prisma calls (read-only surface, named explicitly)", () => {
    const path = resolve(__dirname, "archive-reader.ts");
    const text = readFileSync(path, "utf8");
    const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    const calls = [...code.matchAll(/tx\.\w+\.(\w+)\s*\(/g)].map((m) => m[1]);
    expect(calls.length, "expected the reader to call at least one Prisma method").toBeGreaterThan(0);
    for (const call of calls) {
      expect(call, `unexpected Prisma call "${call}" in archive-reader.ts`).toBe("findMany");
    }
  });
});
