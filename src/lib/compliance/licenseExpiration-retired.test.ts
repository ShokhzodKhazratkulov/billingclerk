import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/**
 * C-17 / C-31 / L3-F2: the F-2 retirement guard, rewritten on the TypeScript
 * compiler API. The original string-blanking pass treated `'`/`"`/`` ` ``
 * inside REGEX LITERALS as string openers (e.g. `value.replace(/'/g, "''")`
 * in src/lib/qbo/class-sync.ts) and desynced for ~4,595 lines across 44
 * tracked files — a `data: { licenseExpiration: when }` inserted into one of
 * those spans was INVISIBLE to the guard (measured: raw-source regex
 * hit=true, guard-pipeline regex hit=false; control on write.ts both true).
 * It was also blind to shorthand `{ licenseExpiration }`, computed keys, and
 * raw-SQL `UPDATE "Driver" SET "licenseExpiration" = ...` — exactly the idiom
 * write.ts's own STEP 4 uses for a DIFFERENT table.
 *
 * An AST walk has none of these failure modes structurally: comments are
 * TRIVIA, never emitted as nodes, so a `// TODO: restore licenseExpiration`
 * comment is invisible to the walker with NO separate stripComments pass
 * (C-62 satisfied by construction, not by a second regex that can itself
 * desync). Regex literals are their own SyntaxKind and are never mistaken
 * for a string boundary because the walker never tokenizes by hand at all —
 * it consumes the compiler's own parse.
 *
 * Flags (per the fix-round spec, verbatim):
 *   (a) PropertyAssignment / ShorthandPropertyAssignment / BindingElement
 *       whose name text is `licenseExpiration` (these three node kinds only
 *       ever appear inside an object literal or a destructuring pattern).
 *   (b) BinaryExpression `=` whose LEFT side is a PropertyAccessExpression
 *       `.licenseExpiration`.
 *   (c) a computed key `["licenseExpiration"]`.
 *   (d) any string/template literal containing "licenseExpiration" inside a
 *       `$executeRaw` / `$queryRaw` / `Prisma.sql` TAGGED TEMPLATE — the raw-
 *       SQL idiom this repo's own write paths use.
 *
 * `git ls-files` enumerates the file list so an untracked scratch file cannot
 * change the verdict.
 */
const REPO_ROOT = join(__dirname, "..", "..", "..");
const SELF = "src/lib/compliance/licenseExpiration-retired.test.ts";
const FIELD = "licenseExpiration";
const RAW_SQL_TAG = /\$executeRaw|\$queryRaw|Prisma\s*\.\s*sql/;

/**
 * MEASURED, not assumed: `git ls-files | grep -lE "licenseExpiration\s*[:=]"`
 * on the retired tree returns exactly these three files, and every one of
 * them is a REFUSAL, not a writer — the naive regex cannot tell "this key
 * SETS the field" from "this key proves the field is REJECTED", because both
 * are object-literal-shaped `licenseExpiration: <value>`:
 *   - validation-drivers.ts: `licenseExpiration: z.never({...}).optional()`
 *     IS the fix (F-2, §6.0(c)) — flagging the refusal itself would be
 *     exactly backwards.
 *   - validation.loads.test.ts / drivers/route.test.ts: both construct a
 *     REQUEST BODY carrying `licenseExpiration: <value>` specifically to
 *     assert the route/schema now REJECTS it (400) — the R-6 mitigation
 *     test (spec §14) this tree adds. A body built to prove rejection reads
 *     identically, character for character, to a write.
 * A repo-wide re-measurement before merge (the same discipline §7's
 * pre-merge re-measurement uses) is the way to keep this list honest as the
 * tree changes — see the liveness test below.
 */
const KNOWN_REFUSAL_SITES = new Set([
  "src/lib/validation-drivers.ts",
  "src/lib/validation.loads.test.ts",
  "src/app/api/drivers/route.test.ts",
]);

function trackedSourceFiles(): string[] {
  const output = execFileSync(
    "git",
    ["ls-files", "--", "src/**/*.ts", "src/**/*.tsx"],
    { cwd: REPO_ROOT, encoding: "utf8" }
  );
  return output
    .split("\n")
    .filter(Boolean)
    .filter((relPath) => relPath !== SELF)
    .filter((relPath) => !relPath.startsWith("prisma/"));
}

interface Offense {
  line: number;
  kind: string;
  text: string;
}

/** Walks one file's AST and returns every WRITE-shaped occurrence of the
 *  retired field. Pure — never touches the filesystem itself. */
function scanSource(relPath: string, source: string): Offense[] {
  const sourceFile = ts.createSourceFile(
    relPath,
    source,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ true,
    relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const offenses: Offense[] = [];
  const lineOf = (node: ts.Node) =>
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

  function visit(node: ts.Node) {
    // (a) PropertyAssignment / ShorthandPropertyAssignment / BindingElement.
    // R2/test-honesty F4: a QUOTED key (`{ "licenseExpiration": when }`) is a
    // StringLiteral name, not an Identifier — a JSON-shaped payload object
    // reads identically to the identifier form and lint does not forbid it.
    if (
      (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
      ((ts.isIdentifier(node.name) && node.name.text === FIELD) ||
        (ts.isStringLiteral(node.name) && node.name.text === FIELD))
    ) {
      offenses.push({ line: lineOf(node), kind: "object-literal-property", text: node.getText(sourceFile) });
    }
    if (ts.isBindingElement(node)) {
      const nameNode = node.propertyName ?? node.name;
      if (ts.isIdentifier(nameNode) && nameNode.text === FIELD) {
        offenses.push({ line: lineOf(node), kind: "binding-element", text: node.getText(sourceFile) });
      }
    }
    // (b) `.licenseExpiration = <value>`.
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === FIELD
    ) {
      offenses.push({ line: lineOf(node), kind: "property-assignment", text: node.getText(sourceFile) });
    }
    // (c) computed key `["licenseExpiration"]`.
    if (
      ts.isComputedPropertyName(node) &&
      ts.isStringLiteralLike(node.expression) &&
      node.expression.text === FIELD
    ) {
      offenses.push({ line: lineOf(node), kind: "computed-key", text: node.getText(sourceFile) });
    }
    // (d) raw SQL naming the field inside a tagged template.
    if (ts.isTaggedTemplateExpression(node)) {
      const tagText = node.tag.getText(sourceFile);
      const templateText = node.template.getText(sourceFile);
      if (RAW_SQL_TAG.test(tagText) && templateText.includes(FIELD)) {
        offenses.push({ line: lineOf(node), kind: "raw-sql-tagged-template", text: templateText.slice(0, 120) });
      }
    }
    // (e) R2/test-honesty F4: the repo's DOMINANT raw-SQL idiom is the
    // Unsafe CALL form (`tx.$executeRawUnsafe("...")`), not a tagged
    // template — 59 call sites across 6 non-test src modules use it. A
    // CallExpression is a different node shape than (d)'s
    // TaggedTemplateExpression, so it needs its own branch.
    if (
      ts.isCallExpression(node) &&
      /\$(execute|query)RawUnsafe$/.test(node.expression.getText(sourceFile))
    ) {
      for (const arg of node.arguments) {
        if (
          (ts.isStringLiteralLike(arg) || ts.isTemplateExpression(arg)) &&
          arg.getText(sourceFile).includes(FIELD)
        ) {
          offenses.push({
            line: lineOf(node),
            kind: "raw-sql-unsafe-call",
            text: node.getText(sourceFile).slice(0, 120),
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return offenses;
}

function scanFile(relPath: string): Offense[] {
  const abs = join(REPO_ROOT, relPath);
  if (!existsSync(abs)) return []; // a deleted-but-still-`git rm`-pending path
  return scanSource(relPath, readFileSync(abs, "utf8"));
}

// Full compiler-AST scans exceeded the five-second unit limit on hosted CI.
// Keep every tracked file and assertion; budget these repository-size checks separately.
describe("licenseExpiration retirement (F-2)", () => {
  it("the known-refusal-site list is not stale — each site still contains a WRITE-shaped occurrence, for the REFUSAL reason named above", () => {
    // If a listed file no longer contains the pattern, or the pattern moved
    // to a NEW file, this exact allowlist has silently drifted into a blind
    // spot. Re-measure with `git ls-files | grep` (this test's own header)
    // before trusting a green run on this file.
    for (const relPath of KNOWN_REFUSAL_SITES) {
      expect(scanFile(relPath).length, relPath).toBeGreaterThan(0);
    }
  });

  it("no scanned file outside the known refusal sites contains a WRITE-shaped licenseExpiration occurrence", { timeout: 30_000 }, () => {
    const offenders: string[] = [];
    for (const relPath of trackedSourceFiles()) {
      if (KNOWN_REFUSAL_SITES.has(relPath)) continue;
      const hits = scanFile(relPath);
      if (hits.length > 0) {
        offenders.push(`${relPath}: ${hits.map((h) => `${h.kind}@${h.line}`).join(", ")}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("driver-license-sync.ts is GONE, not merely unimported", () => {
    // The status-grammar.guard.test.ts "gone, not merely unused" pattern
    // (that file's :65-68): a live export with no importers is an invitation,
    // not a deletion.
    expect(existsSync(join(REPO_ROOT, "src/lib/driver-license-sync.ts"))).toBe(false);
  });
});
