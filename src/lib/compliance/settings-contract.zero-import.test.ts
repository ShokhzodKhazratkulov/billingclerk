import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * C-8 transitive bundle-boundary guard for settings-contract.ts, copied from
 * catalog.zero-import.test.ts (that file's own header explains the walk).
 * Unlike catalog.ts, settings-contract.ts is NOT a leaf — it imports zod,
 * ./catalog and ../compliance-shared, all zero-server-import themselves — so
 * this file's second assertion is "still reaches those two", not "imports
 * nothing", and the walk proves none of that reachable graph is server-only.
 *
 * settings-contract.ts is imported by a "use client" component
 * (compliance-alerts-section.tsx). A future `import { withOrg } from
 * "@/lib/with-org"` here fails `npm run build` with "Can't resolve 'dns'"
 * while tsc/vitest stay green (C-8, docs/DEFECT_LOG.md:491) — this walk
 * catches the regression one commit earlier, in a table that runs everywhere.
 */
const ROOT = process.cwd();
const ENTRY = resolve(ROOT, "src/lib/compliance/settings-contract.ts");

const FORBIDDEN_BARE = /^(server-only|pg|@prisma\/client)$/;
const FORBIDDEN_DIR_PREFIXES = [
  "src/lib/db",
  "src/lib/with-org",
  "src/lib/qbo/",
  "src/lib/storage",
];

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
  if (specifier.startsWith(".")) {
    base = resolve(dirname(fromFile), specifier);
  } else if (specifier.startsWith("@/")) {
    base = resolve(ROOT, "src", specifier.slice(2));
  } else {
    return null;
  }
  const candidates = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

interface WalkResult {
  offenders: string[];
  visited: Set<string>;
}

function walk(entry: string): WalkResult {
  const offenders: string[] = [];
  const visited = new Set<string>();
  const queue: string[] = [entry];

  while (queue.length > 0) {
    const file = queue.shift()!;
    if (visited.has(file)) continue;
    visited.add(file);
    if (!existsSync(file)) continue;
    const source = readFileSync(file, "utf8");
    for (const specifier of extractSpecifiers(source)) {
      if (specifier.startsWith("node:")) {
        offenders.push(`${file} imports node builtin "${specifier}"`);
        continue;
      }
      if (!specifier.startsWith(".") && !specifier.startsWith("@/")) {
        if (FORBIDDEN_BARE.test(specifier)) {
          offenders.push(`${file} imports forbidden package "${specifier}"`);
        }
        continue;
      }
      const resolved = resolveLocal(specifier, file);
      if (!resolved) continue;
      const relFromRoot = resolved.slice(ROOT.length + 1).replace(/\\/g, "/");
      if (FORBIDDEN_DIR_PREFIXES.some((prefix) => relFromRoot.startsWith(prefix))) {
        offenders.push(`${file} transitively reaches "${relFromRoot}"`);
        continue;
      }
      queue.push(resolved);
    }
  }
  return { offenders, visited };
}

describe("settings-contract.ts — zero-server-import, transitively (C-8)", () => {
  it("reaches no server-only module anywhere in its import graph", () => {
    const { offenders } = walk(ENTRY);
    expect(offenders).toEqual([]);
  });

  it("the walk is non-trivial — it DOES reach catalog.ts and compliance-shared.ts (B-7: an empty walk proves nothing)", () => {
    const { visited } = walk(ENTRY);
    const relVisited = [...visited].map((f) => f.slice(ROOT.length + 1).replace(/\\/g, "/"));
    expect(relVisited).toContain("src/lib/compliance/catalog.ts");
    expect(relVisited).toContain("src/lib/compliance-shared.ts");
  });

  it("falsification: importing withOrg here would be caught (proves the guard is not vacuous against the exact regression it exists for)", () => {
    // Fixture-only: prove the WALK MACHINERY flags the forbidden directory,
    // without writing into the real settings-contract.ts (which would be a
    // live regression, not a test of the guard).
    const fixture = resolve(ROOT, "src/lib/with-org.ts");
    expect(existsSync(fixture), "src/lib/with-org.ts must exist for this fixture to mean anything").toBe(true);
    const { offenders } = walk(fixture);
    expect(offenders.length).toBeGreaterThan(0);
  });
});
