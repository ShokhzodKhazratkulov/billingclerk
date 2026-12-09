import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { stripTsComments } from "../../../tests/helpers/strip-ts-comments";

/**
 * C-8 transitive bundle-boundary guard for the seven PURE roadside modules
 * (ARCH-SPEC-tree2 §4.4 rule 1) — the catalog.zero-import.test.ts walker
 * (src/lib/compliance/catalog.zero-import.test.ts:23-118) run over an
 * ENTRIES array. Every "use client" component under src/components/safety/
 * imports from src/lib/roadside/ ONLY these seven; write.ts / read.ts /
 * report-file.ts are server-only and deliberately NOT walked (they would
 * fail by construction — that is the point of the split).
 *
 * Panel L2-F1: ENTRIES is not a hand-maintained list the components can
 * drift away from — a second census derives every `@/lib/roadside/*`
 * specifier the "use client" consumers (src/components/safety/*.tsx and
 * src/lib/hooks/use-roadside.ts) actually import and asserts it is a
 * SUBSET of ENTRIES, so a new pure module reached from the browser bundle
 * must be walked here or the test reds.
 *
 * Falsified by adding `import { withOrg } from "@/lib/with-org"` to
 * derive.ts → red here (and `npm run build` would fail with "Can't resolve
 * 'dns'" — the only runtime gate for this class); by removing
 * refusal-message from ENTRIES → the census subset case reds.
 *
 * Comment-stripped (C-62) with the shared tokenizer-lite strip (string
 * bodies kept, so a `//` inside a string never blanks a real import).
 */
const ROOT = process.cwd();
const ENTRY_RELS = [
  "src/lib/roadside/vocabulary.ts",
  "src/lib/roadside/derive.ts",
  "src/lib/roadside/fine-input.ts",
  "src/lib/roadside/permissions.ts",
  "src/lib/roadside/actions.ts",
  "src/lib/roadside/validation.ts",
  "src/lib/roadside/view.ts",
  "src/lib/roadside/refusal-message.ts",
];
const ENTRIES = ENTRY_RELS.map((rel) => resolve(ROOT, rel));
/** The "use client" consumers whose roadside imports must all be pure entries. */
const CONSUMERS = [
  ...readdirSync(resolve(ROOT, "src/components/safety"))
    .filter((f) => f.endsWith(".tsx"))
    .map((f) => `src/components/safety/${f}`),
  "src/lib/hooks/use-roadside.ts",
];

const FORBIDDEN_BARE = /^(server-only|pg|@prisma\/client)$/;
const FORBIDDEN_DIR_PREFIXES = ["src/lib/db", "src/lib/with-org", "src/lib/qbo/", "src/lib/storage"];

function extractSpecifiers(source: string): string[] {
  const specs: string[] = [];
  const code = stripTsComments(source);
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
    if (!existsSync(file)) continue;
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
      const relFromRoot = resolved.slice(ROOT.length + 1).replace(/\\/g, "/");
      if (FORBIDDEN_DIR_PREFIXES.some((prefix) => relFromRoot.startsWith(prefix))) {
        offenders.push(`${file} transitively reaches "${relFromRoot}"`);
        continue;
      }
      queue.push(resolved);
    }
  }
  return offenders;
}

describe("roadside pure modules — zero-server-import, transitively (C-8)", () => {
  for (const entry of ENTRIES) {
    it(`${entry.slice(ROOT.length + 1)} reaches no server-only module`, () => {
      expect(existsSync(entry), `${entry} must exist`).toBe(true);
      expect(walk(entry)).toEqual([]);
    });
  }

  it("vocabulary.ts and permissions.ts import nothing (they are the leaves)", () => {
    for (const leaf of ["src/lib/roadside/vocabulary.ts", "src/lib/roadside/permissions.ts"]) {
      expect(extractSpecifiers(readFileSync(resolve(ROOT, leaf), "utf8")), leaf).toEqual([]);
    }
  });

  it("every @/lib/roadside/* module the browser-side consumers import is one of the walked ENTRIES (panel L2-F1)", () => {
    const imported = new Set<string>();
    for (const rel of CONSUMERS) {
      for (const spec of extractSpecifiers(readFileSync(resolve(ROOT, rel), "utf8"))) {
        if (spec.startsWith("@/lib/roadside/")) imported.add(`src/lib/roadside/${spec.slice("@/lib/roadside/".length)}.ts`);
      }
    }
    expect(imported.size, "the census must find roadside imports (a scan finding nothing proves nothing)").toBeGreaterThan(3);
    const notWalked = [...imported].filter((rel) => !ENTRY_RELS.includes(rel));
    expect(notWalked).toEqual([]);
  });

  it("the roadside header uses bounded search instead of the full load ledger", () => {
    const source = stripTsComments(
      readFileSync(resolve(ROOT, "src/components/safety/roadside-header-form.tsx"), "utf8")
    );
    expect(source).not.toMatch(/\buseLoads\b/);
    expect(source).toMatch(/\buseSearch\b/);
  });

  it("the walker itself is not vacuous: a fixture importing @/lib/with-org is flagged", () => {
    // Drive the same resolver over an in-memory specifier list by pointing
    // at a real file that DOES import with-org (the route boundary).
    const offenders = walk(resolve(ROOT, "src/lib/audit-critical.ts"));
    expect(offenders.length).toBeGreaterThan(0);
  });
});
