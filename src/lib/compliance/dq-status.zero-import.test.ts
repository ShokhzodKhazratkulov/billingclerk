import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * C-8 transitive bundle-boundary guard for dq-status.ts — the same walker as
 * catalog.zero-import.test.ts, deliberately duplicated rather than shared: a
 * bug in one guard's helper must not silently break the other's coverage too.
 * See catalog.zero-import.test.ts for the full rationale (this module also
 * renders on the slots table + version drawer + nav badge, so it must be
 * askable without dragging Prisma into the browser bundle).
 */
const ROOT = process.cwd();
const ENTRY = resolve(ROOT, "src/lib/compliance/dq-status.ts");

const FORBIDDEN_BARE = /^(server-only|pg|@prisma\/client)$/;
const FORBIDDEN_DIR_PREFIXES = [
  "src/lib/db",
  "src/lib/with-org",
  "src/lib/qbo/",
  "src/lib/storage",
];

/** Strip block and line comments so a guard can never match its own
 *  explaining prose (C-62, docs/DEFECT_LOG.md:3928). */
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

function walk(entry: string): { offenders: string[] } {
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
  return { offenders };
}

describe("dq-status.ts — zero-server-import, transitively (C-8)", () => {
  it("reaches no server-only module anywhere in its import graph", () => {
    const { offenders } = walk(ENTRY);
    expect(offenders).toEqual([]);
  });

  it("only imports catalog.ts and date-utils.ts (its declared allowlist)", () => {
    const source = readFileSync(ENTRY, "utf8");
    const specifiers = extractSpecifiers(source);
    expect(specifiers.sort()).toEqual(["./catalog", "@/lib/date-utils"].sort());
  });
});
