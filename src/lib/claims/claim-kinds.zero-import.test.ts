import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * C-8 transitive bundle-boundary guard for the five client-safe claim
 * modules (spec §8.8). Copies src/lib/compliance/catalog.zero-import.test.ts's
 * walk: resolve relative and `@/`-aliased specifiers exactly as tsconfig
 * does, and fail if ANY reachable module is a forbidden bare specifier, a
 * `node:` builtin, or resolves under a server-only directory.
 *
 * claim-kinds.ts is additionally asserted to be a LEAF (zero specifiers).
 *
 * Comment-stripped (C-62): the leaf's own header literally names
 * db/with-org/pg/storage in prose.
 */
const ROOT = process.cwd();
const ENTRIES = [
  "src/lib/claims/claim-kinds.ts",
  "src/lib/claims/claim-view.ts",
  "src/lib/claims/claim-evidence-view.ts",
  "src/lib/claims/claim-validation.ts",
  "src/lib/hooks/claim-keys.ts",
] as const;

const FORBIDDEN_BARE = /^(server-only|pg|@prisma\/client)$/;
const FORBIDDEN_DIR_PREFIXES = ["src/lib/db", "src/lib/with-org", "src/lib/qbo/", "src/lib/storage"];

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function extractSpecifiers(source: string): string[] {
  const specs: string[] = [];
  const code = stripComments(source);
  const re = /(?:from|import)[ \t]*\(?[ \t]*["']([^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) specs.push(m[1]);
  return specs;
}

function resolveLocal(specifier: string, fromFile: string): string | null {
  let base: string | null = null;
  if (specifier.startsWith(".")) base = resolve(dirname(fromFile), specifier);
  else if (specifier.startsWith("@/")) base = resolve(ROOT, "src", specifier.slice(2));
  else return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function walk(entry: string): string[] {
  const offenders: string[] = [];
  const visited = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (visited.has(file)) continue;
    visited.add(file);
    if (!existsSync(file)) {
      offenders.push(`${file} does not exist`);
      continue;
    }
    for (const specifier of extractSpecifiers(readFileSync(file, "utf8"))) {
      if (specifier.startsWith("node:")) {
        offenders.push(`${file} imports node builtin "${specifier}"`);
        continue;
      }
      if (!specifier.startsWith(".") && !specifier.startsWith("@/")) {
        if (FORBIDDEN_BARE.test(specifier)) offenders.push(`${file} imports forbidden package "${specifier}"`);
        continue;
      }
      const resolved = resolveLocal(specifier, file);
      if (!resolved) continue;
      const rel = resolved.slice(ROOT.length + 1).replace(/\\/g, "/");
      if (FORBIDDEN_DIR_PREFIXES.some((prefix) => rel.startsWith(prefix))) {
        offenders.push(`${file} transitively reaches "${rel}"`);
        continue;
      }
      queue.push(resolved);
    }
  }
  return offenders;
}

describe("claims client-safe modules — zero-server-import, transitively (C-8)", () => {
  for (const entry of ENTRIES) {
    it(`${entry} reaches no server-only module anywhere in its import graph`, () => {
      expect(walk(resolve(ROOT, entry))).toEqual([]);
    });
  }

  it("claim-kinds.ts itself imports nothing (it is the leaf)", () => {
    const source = readFileSync(resolve(ROOT, "src/lib/claims/claim-kinds.ts"), "utf8");
    expect(extractSpecifiers(source)).toEqual([]);
  });
});
