import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * C-8 transitive bundle-boundary guard for catalog.ts.
 *
 * The repo's existing precedent (src/lib/mobile/trip-work-contract.test.ts)
 * checks only the module's OWN source text for forbidden `from "…"` strings.
 * That is not enough for catalog.ts: the file imports NOTHING at all, so its
 * own text was never the risk — the risk is a FUTURE edit that adds one import,
 * which then pulls in a whole subtree transitively. C-8 is explicitly a
 * transitive defect (docs/DEFECT_LOG.md:491: "directly OR transitively").
 *
 * So this walks the real import graph from catalog.ts, resolving relative and
 * `@/`-aliased specifiers exactly as tsconfig does (`@/* -> ./src/*`), and
 * fails if ANY reachable module is a forbidden bare specifier or resolves
 * under a server-only directory. This does not replace `npm run build` — that
 * stays the only gate that catches the real runtime bundler failure
 * (docs/QUICKMANAGE_IMPLEMENTATION_PLAN.md:1682) — it catches the regression
 * one commit earlier, in a table that runs everywhere.
 */
const ROOT = process.cwd();
const ENTRY = resolve(ROOT, "src/lib/compliance/catalog.ts");

const FORBIDDEN_BARE = /^(server-only|pg|@prisma\/client)$/;
const FORBIDDEN_DIR_PREFIXES = [
  "src/lib/db",
  "src/lib/with-org",
  "src/lib/qbo/",
  "src/lib/storage",
];

/** Strip block and line comments so a guard can never match its own
 *  explaining prose (C-62, docs/DEFECT_LOG.md:3928) — catalog.ts's own header
 *  literally contains the text `import "server-only"` inside a comment,
 *  describing what compliance-expiring.ts does. Blanking preserves line
 *  count/offsets, matching status-grammar.guard.test.ts's convention. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function extractSpecifiers(source: string): string[] {
  const specs: string[] = [];
  const code = stripComments(source);
  // Static imports/exports and dynamic import() — covers every form this repo
  // uses. The gap between the keyword and the quote/paren is confined to a
  // SINGLE LINE (no \n) so this cannot leap across the file the way a bare
  // \s* would once comments are gone but blank lines remain.
  const re = /(?:from|import)[ \t]*\(?[ \t]*["']([^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) specs.push(m[1]);
  return specs;
}

/** Resolve a specifier to an absolute file path, or null for an unresolved
 *  bare package (node_modules) — the forbidden-bare check runs on the RAW
 *  specifier, so an unresolved node_modules package still gets checked. */
function resolveLocal(specifier: string, fromFile: string): string | null {
  let base: string | null = null;
  if (specifier.startsWith(".")) {
    base = resolve(dirname(fromFile), specifier);
  } else if (specifier.startsWith("@/")) {
    base = resolve(ROOT, "src", specifier.slice(2));
  } else {
    return null; // bare package specifier — not walked further
  }
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

interface WalkResult {
  offenders: string[];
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
        continue; // other bare packages are not walked further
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
  return { offenders };
}

describe("catalog.ts — zero-server-import, transitively (C-8)", () => {
  it("reaches no server-only module anywhere in its import graph", () => {
    const { offenders } = walk(ENTRY);
    expect(offenders).toEqual([]);
  });

  it("the entry file itself imports nothing (it is the leaf)", () => {
    const source = readFileSync(ENTRY, "utf8");
    expect(extractSpecifiers(source)).toEqual([]);
  });
});
