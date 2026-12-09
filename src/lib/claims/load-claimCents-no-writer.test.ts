import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The C-43 / D-1 RETIREMENT GUARD for `Load.claimCents` (spec §0.1, §7,
 * §8.12, R1-F4): the column stays WRITER-LESS in src/** until SAF-4b names
 * its authorized writer, because its only production reader — settlement
 * assembly (settlement-assembly.ts:437-460) — turns a non-zero value into a
 * PROPOSED DRIVER CHARGEBACK line with no signed authorization behind it
 * (§12.1).
 *
 * An ALLOWLIST guard, not a "writer-shaped" scan (R1-F4): the route a real
 * writer takes in THIS codebase is not `data: { claimCents }` — it is the
 * spread. `loadUpdateSchema = loadCreateSchema.omit(…).partial()…strict()`
 * (validation.ts) feeds `tx.load.update({ data: { ...cleanUpdateData } })`
 * (app/api/loads/route.ts), so ONE added zod key in a file a data-shape scan
 * never reads makes every PUT a writer. So this asserts the PROPERTY: over
 * every tracked non-test `src/**` file, after stripping comments AND
 * string/template literals (C-62), the identifier `claimCents` appears ONLY
 * in the measured read sites below, and never more often than measured. A
 * new file, or a higher count in an allowlisted file, fails with the
 * offending `file:line`.
 *
 * A second pass over string/template literals (NOT stripped) fails on
 * `claimCents` inside any `$executeRaw(Unsafe)?` / `$queryRaw` literal and on
 * an `UPDATE "Load" … claimCents` statement — the raw-SQL route.
 *
 * Measured on f5130bab + this tree (2026-08-29): settlement-assembly.ts 15,
 * settlements/lines/route.ts 2 (`snapshot.claimCents` cap + remove); the
 * loads/update-audit.ts occurrence is a STRING in LOAD_FIELDS (a diff key),
 * invisible to the identifier pass and not a raw write. Raising a ceiling is
 * a reviewed edit with a comment saying which read was added and why.
 */
const REPO_ROOT = join(__dirname, "..", "..", "..");

/** file → maximum identifier occurrences (comments + strings stripped). */
const ALLOWED_READ_SITES: Record<string, number> = {
  "src/lib/settlement-assembly.ts": 15,
  "src/app/api/settlements/lines/route.ts": 2,
};

function stripCommentsAndStrings(source: string): string {
  const out: string[] = [];
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      const q = ch;
      i += 1;
      while (i < n && source[i] !== q) {
        if (source[i] === "\\") i += 1;
        i += 1;
      }
      i += 1;
      out.push(" ");
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      while (i < n && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    out.push(ch);
    i += 1;
  }
  return out.join("");
}

function stripCommentsOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function scannedFiles(): string[] {
  return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "src/**/*.ts", "src/**/*.tsx"], { cwd: REPO_ROOT, encoding: "utf8" })
    .split("\0")
    .filter(Boolean)
    .filter((rel) => !/\.test\.tsx?$/.test(rel) && !/\.db\.test\.ts$/.test(rel) && !/fixture/.test(rel));
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

describe("Load.claimCents stays writer-less (C-43 / D-1 retirement guard)", () => {
  const files = scannedFiles();

  it("the census is non-empty and every allowlisted file is still tracked", () => {
    expect(files.length).toBeGreaterThan(100);
    for (const rel of Object.keys(ALLOWED_READ_SITES)) expect(files, rel).toContain(rel);
  });

  it("the identifier claimCents appears ONLY at the allowlisted read sites, never more often than measured", () => {
    const offenders: string[] = [];
    for (const rel of files) {
      const code = stripCommentsAndStrings(readFileSync(join(REPO_ROOT, rel), "utf8"));
      const hits = [...code.matchAll(/\bclaimCents\b/g)];
      if (hits.length === 0) continue;
      const ceiling = ALLOWED_READ_SITES[rel];
      if (ceiling === undefined) {
        offenders.push(`${rel}:${lineOf(code, hits[0].index!)} — claimCents in a file that is not an allowlisted read site (${hits.length} occurrence(s))`);
      } else if (hits.length > ceiling) {
        offenders.push(`${rel}:${lineOf(code, hits[ceiling].index!)} — ${hits.length} occurrences, ceiling ${ceiling}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the allowlisted read sites still read it (a stale allowlist entry is a failure, like check-loc's ratchet)", () => {
    for (const [rel, ceiling] of Object.entries(ALLOWED_READ_SITES)) {
      const code = stripCommentsAndStrings(readFileSync(join(REPO_ROOT, rel), "utf8"));
      const count = (code.match(/\bclaimCents\b/g) ?? []).length;
      expect(count, `${rel} ceiling ${ceiling} vs ${count} — lower the ceiling`).toBe(ceiling);
    }
  });

  it("no raw-SQL literal names claimCents inside $executeRaw/$queryRaw, and no UPDATE \"Load\" statement touches it", () => {
    const offenders: string[] = [];
    for (const rel of files) {
      const code = stripCommentsOnly(readFileSync(join(REPO_ROOT, rel), "utf8"));
      for (const m of code.matchAll(/\$(?:executeRaw|queryRaw)(?:Unsafe)?\s*(?:<[^>]*>)?\s*(?:`|\()/g)) {
        const start = m.index!;
        const literalEnd = code.indexOf("`", code.indexOf("`", start) + 1);
        const literal = code.slice(start, literalEnd === -1 ? start + 2000 : literalEnd + 1);
        if (/claimCents/.test(literal)) offenders.push(`${rel}:${lineOf(code, start)} — raw SQL names claimCents`);
      }
      for (const m of code.matchAll(/UPDATE\s+(?:ONLY\s+)?(?:public\.)?"?Load"?\b[^;]{0,500}claimCents/gi)) {
        offenders.push(`${rel}:${lineOf(code, m.index!)} — UPDATE "Load" … claimCents`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the guard reads code, not prose: a claimCents mention in a comment or a plain string is invisible to the identifier pass (C-62)", () => {
    const sample = `// claimCents in a comment\nconst k = "claimCents";\nconst v = \`\${x} claimCents\`;\n`;
    expect((stripCommentsAndStrings(sample).match(/\bclaimCents\b/g) ?? []).length).toBe(0);
    const real = `const c = load.claimCents; tx.load.update({ data: { claimCents: 1 } });`;
    expect((stripCommentsAndStrings(real).match(/\bclaimCents\b/g) ?? []).length).toBe(2);
  });
});
