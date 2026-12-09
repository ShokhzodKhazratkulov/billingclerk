import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * C-17: "which version is current" is a LOOKUP (supersededAt IS NULL) owned by
 * doc-current.ts (reads) and write.ts (the supersede write + the STEP-4/5/6
 * transaction). A second product file spelling the column is how two surfaces
 * come to disagree about which med card is live — the exact defect class this
 * whole spine exists to kill (§12.2).
 *
 * E3/L3-F3: rewritten as a repo-wide scan (git ls-files over ALL of
 * src/**\/*.ts(x)) with an EXPLICIT EXCLUSION list, replacing the old
 * SCOPE_DIRS/SCOPE_FILES INCLUSION list. The old inclusion scope omitted
 * `src/lib/hooks` and every page under `src/app/(app)` — a legitimate OR
 * illegitimate compliance consumer added in either place was invisible to
 * the scan BY CONSTRUCTION, not merely unlisted. Under exclusion-by-default,
 * a NEW file always starts IN SCOPE; only a reviewed, named entry below can
 * opt it out. Comment-stripped (C-62): a guard that matches its own
 * explaining comment protects nothing.
 */
const REPO_ROOT = join(__dirname, "..", "..", "..");
const SELF = "src/lib/compliance/no-inline-current-version.test.ts";
const TOKEN = /supersededAt/g;

/** Whole directories excluded, each with the one reason. */
const EXCLUDED_DIRS: ReadonlyArray<{ prefix: string; reason: string }> = [
  {
    prefix: "src/lib/mcp/",
    reason:
      "McpInboxProposal.supersededAt is a REAL, UNRELATED column (an inbox proposal's own supersession) — the named false positive a repo-wide scan would otherwise report on day one.",
  },
];

/** Individual files excluded, each with the one reason. */
const EXCLUDED_FILES: ReadonlyArray<{ path: string; reason: string }> = [
  { path: SELF, reason: "this file's own doc comment and regex literal name the token" },
  { path: "src/lib/compliance/doc-current.ts", reason: "THE current-version resolver — the one legitimate reader" },
  {
    path: "src/lib/compliance/doc-current.test.ts",
    reason:
      "A1: unit-tests doc-current.ts's own supersededOnFor(version) projection directly — a DISPLAY-ONLY day-string helper, never a current-ness decision (see doc-current.ts's own doc comment) — so its fixtures necessarily construct a { supersededAt } object to pass in, the same way compliance-lock-order.test.ts's prose names the column to assert write.ts's resolver behaviour",
  },
  {
    path: "src/lib/compliance/write.ts",
    reason: "STEP 5 reads the outgoing current version id before superseding it — the other legitimate resolver (L2-F3)",
  },
  {
    path: "src/lib/compliance/compliance-lock-order.test.ts",
    reason: "asserts write.ts's STEP 4/5/6 marker ORDER; its own prose names the column",
  },
  {
    path: "src/lib/compliance-expiring.ts",
    reason:
      "D-13 escape hatch (spec §13): the fleet-wide expiring reader needs the expiresOn range AND the driver-active filter in the SAME query as the current-version lookup, for one capped soonest-first read across the whole org — decomposing through doc-current.ts's per-subject helpers would mean an N+1 read per slot",
  },
  {
    path: "src/lib/hooks/use-compliance-docs.ts",
    reason: "declares supersededAt only as a TYPE FIELD on the wire shape (ComplianceVersion) — never a resolver query",
  },
  {
    path: "src/lib/rls-ddl-compliance.test.ts",
    reason: "asserts the partial-unique index's DDL predicate TEXT against pg_indexes — a string comparison, never a resolver",
  },
];

function isExcluded(rel: string): boolean {
  if (EXCLUDED_FILES.some((f) => f.path === rel)) return true;
  if (EXCLUDED_DIRS.some((d) => rel.startsWith(d.prefix))) return true;
  return false;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function trackedSourceFiles(): string[] {
  const output = execFileSync(
    "git",
    ["ls-files", "--", "src/**/*.ts", "src/**/*.tsx"],
    { cwd: REPO_ROOT, encoding: "utf8" }
  );
  return output.split("\n").filter(Boolean);
}

describe("supersededAt — the one-resolver rule (C-17)", () => {
  it("appears in product/test source ONLY in the excluded files/dirs above", () => {
    const offenders: string[] = [];
    for (const rel of trackedSourceFiles()) {
      if (isExcluded(rel)) continue;
      if (rel.endsWith(".db.test.ts")) continue; // db fixtures seed rows directly by design
      const abs = join(REPO_ROOT, rel);
      if (!existsSync(abs)) continue; // a deleted-but-still-`git rm`-pending path
      const code = stripComments(readFileSync(abs, "utf8"));
      if (TOKEN.test(code)) offenders.push(rel);
      TOKEN.lastIndex = 0;
    }
    expect(offenders).toEqual([]);
  });

  it("doc-current.ts and write.ts both DO reference the token — the census stays non-empty", () => {
    for (const rel of ["src/lib/compliance/doc-current.ts", "src/lib/compliance/write.ts"]) {
      const code = stripComments(readFileSync(join(REPO_ROOT, rel), "utf8"));
      expect(TOKEN.test(code), rel).toBe(true);
      TOKEN.lastIndex = 0;
    }
  });

  it("every excluded FILE entry still contains the token SOMEWHERE (code or comment) — a stale exclusion is a silent widening of the scan", () => {
    // RAW text, deliberately NOT comment-stripped: some entries (this file's
    // own doc comment, compliance-lock-order.test.ts's prose) are excluded
    // BECAUSE their only mention is inside a comment — stripping first would
    // make every one of those look stale.
    for (const { path } of EXCLUDED_FILES) {
      const abs = join(REPO_ROOT, path);
      if (!existsSync(abs)) continue;
      const raw = readFileSync(abs, "utf8");
      expect(/supersededAt/.test(raw), path).toBe(true);
    }
  });
});
