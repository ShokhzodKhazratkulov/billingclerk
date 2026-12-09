import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/**
 * FLT-1's truckNumber authority retirement (C-17/C-31, spec §1.3/§5.5/§6/§8.6).
 * Copied from licenseExpiration-retired.test.ts's AST-walk machinery
 * (that file's :1-40 explains why a compiler-API walk beats string-blanking:
 * comments are TRIVIA, never emitted as nodes, and regex literals are their
 * own SyntaxKind, so neither can desync the guard the way the pre-tree-1
 * regex pass did across 4,595 lines).
 *
 * THE PROPERTY IS DIFFERENT AND THE GUARD SAYS SO: unlike licenseExpiration
 * (a second independent authority with its own writers), `truckNumber` is a
 * SURVIVING DERIVED MIRROR — driver-equipment.ts keeps writing it, and
 * validation-drivers.ts keeps refusing it on the wire (spec §0.7, §1.3). This
 * guard does NOT ban the identifier — it bans RESOLVING A UNIT FROM IT:
 *
 *   (a) a property named truckNumber with an ancestor PropertyAssignment
 *       named "where" — a query FILTER on the column (search.ts / class-sync.ts's
 *       retired shape).
 *   (b) a property named truckNumber with an ancestor PropertyAssignment
 *       named "data", outside ALLOWED_DATA_SITES — a second WRITER.
 *   (c) raw SQL naming truckNumber inside a $executeRaw/$queryRaw/Prisma.sql
 *       tagged template, or a $executeRawUnsafe/$queryRawUnsafe call.
 *   (d) [G1/L3-F1] a property under a "where" ancestor whose NAME is
 *       something else but whose VALUE is truckNumber — an Identifier or a
 *       PropertyAccessExpression whose `.name.text === "truckNumber"` used
 *       as a property INITIALIZER, e.g. `where: { unitNumber:
 *       driver.truckNumber }` or the destructured
 *       `const { truckNumber } = driver; ... where: { unitNumber:
 *       truckNumber }`. (a) only catches the field NAMED truckNumber as a
 *       filter; the natural next slip an engineer writes is resolving a
 *       DIFFERENT column (unitNumber) FROM truckNumber's value, and (a)'s
 *       node-name check cannot see that at all — measured: it stayed 5/5
 *       green against this exact shape before this flag existed.
 *
 * A guard that also flagged driver-equipment.ts's write, validation-drivers.ts's
 * refusal, driver-audit.ts's audit snapshot, or any render site would be
 * banning the mirror itself — exactly backwards (§0.7's argument) and a guard
 * nobody would keep (falsification 4 below pins this).
 *
 * R2-F3 (test-honesty re-review): ALLOWED_DATA_SITES used to also list
 * driver-equipment.ts and driver-equipment.test.ts, but MEASURED
 * (scanSource(..., applyAllowlist=false)) neither file can EVER produce a
 * "written-outside-mirror" AST hit at all — their write shape is a bare
 * returned/expected object literal, never nested under a literal `data:` key
 * in either file (the real production write site, src/app/api/drivers/
 * route.ts, only ever SPREADS `...driverEquipmentData(...)` into `data:`,
 * which carries no child PropertyAssignment named truckNumber). Those two
 * entries were VESTIGIAL — deleted rather than kept as a dead allowlist a
 * future engineer might assume is load-bearing. The one entry that IS
 * genuinely exempted (src/app/api/drivers/route.test.ts's `data:
 * expect.objectContaining({ truckNumber: ... })` mock assertions) stays,
 * checked by the STRICT written-outside-mirror count, never the weaker
 * "a mirror property node exists somewhere" check this file used to run for
 * all three entries.
 *
 * HONEST LIMIT (this whole file, not only flag (d)): a syntactic AST walk
 * over literal property shapes cannot see a LOCAL ALIAS carried through a
 * later, differently-named binding this walk does not trace (e.g. rebinding
 * `driver.truckNumber` to `key`, doing other work, then filtering on `key`
 * several statements later) or an IN-MEMORY resolution that is never a
 * Prisma `where:` at all (`trucks.find((t) => t.unitNumber ===
 * row.truckNumber)`) — the same class of gap
 * compliance-tx-error-swallow.test.ts's header documents for its own
 * parameter-shape matching.
 */
const REPO_ROOT = join(__dirname, "..", "..", "..");
const SELF = "src/lib/compliance/truckNumber-retired.test.ts";
const FIELD = "truckNumber";
const RAW_SQL_TAG = /\$executeRaw|\$queryRaw|Prisma\s*\.\s*sql/;

/**
 * MEASURED (spec §6.4; R2-F3 removed the two vestigial entries — see the
 * header): the one remaining site that genuinely writes `data: {
 * truckNumber }` under a literal `data:` ancestor outside the resolution
 * ban's scope. driver-equipment.ts (THE mirror writer, §1.3) and its own
 * test file never need this exemption — their write shape can never trip
 * "written-outside-mirror" in the first place (MEASURED, see the header).
 */
const ALLOWED_DATA_SITES = new Set(["src/app/api/drivers/route.test.ts"]);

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

/** True when `node` is nested (at any depth) inside an object-literal
 *  PropertyAssignment whose OWN key is `ancestorName` — e.g. is this
 *  `truckNumber` property somewhere inside a `where: { ... }` object. */
function hasAncestorPropertyNamed(node: ts.Node, ancestorName: string): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (
      ts.isPropertyAssignment(current) &&
      ts.isIdentifier(current.name) &&
      current.name.text === ancestorName
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

/** Identifier `truckNumber`, or a PropertyAccessExpression `x.truckNumber` —
 *  the mirror's field used as a VALUE, never as a property key (flag (d)).
 *  R2-F3 widened this to walk the initializer SUBTREE (measured [] before
 *  this widening): unwraps a `?? fallback` / `|| fallback` on the LEFT side
 *  (`driver.truckNumber ?? ""`), a method call chained off the value
 *  (`driver.truckNumber?.trim()`), the value passed as an ARGUMENT to a
 *  helper (`norm(driver.truckNumber)`), the value inside an array literal
 *  (`{ in: [driver.truckNumber] }`), a template-literal interpolation
 *  (`` `${driver.truckNumber}` ``), and parentheses — so none of those
 *  spellings hides the mirror reference from the scan. */
function isMirrorValueReference(expr: ts.Expression): boolean {
  if (ts.isIdentifier(expr)) return expr.text === FIELD;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text === FIELD;
  if (ts.isParenthesizedExpression(expr)) return isMirrorValueReference(expr.expression);
  if (
    ts.isBinaryExpression(expr) &&
    (expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      expr.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  ) {
    return isMirrorValueReference(expr.left);
  }
  // A call: either a method chained off the mirror value itself
  // (`driver.truckNumber?.trim()` — the callee's OWN object is the mirror
  // reference), or a helper wrapping it as an argument (`norm(driver.
  // truckNumber)`).
  if (ts.isCallExpression(expr)) {
    if (ts.isPropertyAccessExpression(expr.expression) && isMirrorValueReference(expr.expression.expression)) {
      return true;
    }
    return expr.arguments.some((arg) => isMirrorValueReference(arg));
  }
  // `{ in: [driver.truckNumber] }` — the mirror value inside an array literal.
  if (ts.isArrayLiteralExpression(expr)) {
    return expr.elements.some((el) => isMirrorValueReference(el));
  }
  // A template literal interpolating the mirror value:
  // `` `${driver.truckNumber}` ``.
  if (ts.isTemplateExpression(expr)) {
    return expr.templateSpans.some((span) => isMirrorValueReference(span.expression));
  }
  return false;
}

function scanSource(
  relPath: string,
  source: string,
  /** G1/L3-F1: pass false to scan as though NO file were allowlisted — how
   *  the liveness check (below) proves ALLOWED_DATA_SITES entries are not
   *  stale, without a raw-source regex. */
  applyAllowlist = true
): Offense[] {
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
  const isAllowedDataSite = applyAllowlist && ALLOWED_DATA_SITES.has(relPath);

  function fieldNamedNodes(node: ts.Node): ts.Node[] {
    const matches: ts.Node[] = [];
    if (
      (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
      ((ts.isIdentifier(node.name) && node.name.text === FIELD) ||
        (ts.isStringLiteral(node.name) && node.name.text === FIELD))
    ) {
      matches.push(node);
    }
    if (ts.isBindingElement(node)) {
      const nameNode = node.propertyName ?? node.name;
      if (ts.isIdentifier(nameNode) && nameNode.text === FIELD) matches.push(node);
    }
    return matches;
  }

  function visit(node: ts.Node) {
    // (a)/(b): a truckNumber-named node under a "where" or "data" ancestor.
    for (const match of fieldNamedNodes(node)) {
      if (hasAncestorPropertyNamed(match, "where")) {
        offenses.push({ line: lineOf(match), kind: "resolved-in-where", text: match.getText(sourceFile) });
      } else if (hasAncestorPropertyNamed(match, "data") && !isAllowedDataSite) {
        offenses.push({ line: lineOf(match), kind: "written-outside-mirror", text: match.getText(sourceFile) });
      }
    }
    // (d) a DIFFERENTLY-named property under a "where" ancestor whose VALUE
    // resolves-from-mirror — `where: { unitNumber: driver.truckNumber }` or
    // the destructured `where: { unitNumber: truckNumber }`. Independent of
    // (a): (a) matches the NODE NAME, this matches the NODE VALUE.
    if (
      ts.isPropertyAssignment(node) &&
      isMirrorValueReference(node.initializer) &&
      hasAncestorPropertyNamed(node, "where")
    ) {
      offenses.push({ line: lineOf(node), kind: "resolved-from-mirror", text: node.getText(sourceFile) });
    }
    // (c) raw SQL naming the field inside a tagged template.
    if (ts.isTaggedTemplateExpression(node)) {
      const tagText = node.tag.getText(sourceFile);
      const templateText = node.template.getText(sourceFile);
      if (RAW_SQL_TAG.test(tagText) && templateText.includes(FIELD)) {
        offenses.push({ line: lineOf(node), kind: "raw-sql-tagged-template", text: templateText.slice(0, 120) });
      }
    }
    // (c continued) the repo's DOMINANT raw-SQL idiom: $executeRawUnsafe/
    // $queryRawUnsafe CALLS (a CallExpression, a different node shape than a
    // TaggedTemplateExpression, so it needs its own branch — the same gap
    // licenseExpiration-retired.test.ts's flag (e) closed).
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
  if (!existsSync(abs)) return [];
  return scanSource(relPath, readFileSync(abs, "utf8"));
}

// Full compiler-AST scans exceeded the five-second unit limit on hosted CI.
// Keep every tracked file and assertion; budget these repository-size checks separately.
describe("truckNumber unit-RESOLUTION retirement (C-17/C-31, FLT-1)", () => {
  it("no file resolves a unit by FILTERING on truckNumber (a `where:` ancestor) — search.ts and class-sync.ts's retired shape, INCLUDING resolving a DIFFERENT column from truckNumber's value (G1/L3-F1 flag (d))", { timeout: 30_000 }, () => {
    const offenders: string[] = [];
    for (const relPath of trackedSourceFiles()) {
      const hits = scanFile(relPath).filter(
        (h) => h.kind === "resolved-in-where" || h.kind === "resolved-from-mirror"
      );
      if (hits.length > 0) offenders.push(`${relPath}: ${hits.map((h) => `${h.kind}@${h.line}`).join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });

  it("no file WRITES truckNumber (a `data:` ancestor) outside the one sanctioned mirror writer", { timeout: 30_000 }, () => {
    const offenders: string[] = [];
    for (const relPath of trackedSourceFiles()) {
      const hits = scanFile(relPath).filter((h) => h.kind === "written-outside-mirror");
      if (hits.length > 0) offenders.push(`${relPath}: ${hits.map((h) => `${h.kind}@${h.line}`).join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });

  it("no raw SQL anywhere names truckNumber (tagged template or *Unsafe call)", { timeout: 30_000 }, () => {
    const offenders: string[] = [];
    for (const relPath of trackedSourceFiles()) {
      const hits = scanFile(relPath).filter((h) => h.kind.startsWith("raw-sql"));
      if (hits.length > 0) offenders.push(`${relPath}: ${hits.map((h) => `${h.kind}@${h.line}`).join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });

  it("the allowlist is not stale — its ONE entry still contains a real, AST-visible truckNumber data-write node (G1/L3-F1/R2-F3: never a raw-source regex a comment could also satisfy, C-62)", () => {
    // R2-F3: this used to also loop over driver-equipment.ts and
    // driver-equipment.test.ts with a WEAKER "a mirror property node exists
    // somewhere" check, because MEASURED (scanSource(..., applyAllowlist=
    // false)) neither file can ever produce a "written-outside-mirror" AST
    // hit at all — driverEquipmentData()'s result is only ever wrapped in a
    // real `data: {...}` by its CALLER via object SPREAD (`data: {
    // ...driverEquipmentData(resolved.assets) }`, src/app/api/drivers/
    // route.ts:85,194), which carries no child PropertyAssignment named
    // "truckNumber" at all. Those two entries were VESTIGIAL and are gone
    // (see the header) — ALLOWED_DATA_SITES now has exactly one entry, the
    // one that DOES have a literal `data:` ancestor:
    // src/app/api/drivers/route.test.ts's mock assertions (`data:
    // expect.objectContaining({ truckNumber: ... })`), checked with the
    // STRICT written-outside-mirror count (never the weaker property-exists
    // check the old raw-regex liveness check could vacuously satisfy).
    expect([...ALLOWED_DATA_SITES]).toEqual(["src/app/api/drivers/route.test.ts"]);
    const strictEntry = "src/app/api/drivers/route.test.ts";
    const strictSource = readFileSync(join(REPO_ROOT, strictEntry), "utf8");
    const unfiltered = scanSource(strictEntry, strictSource, /* applyAllowlist */ false).filter(
      (h) => h.kind === "written-outside-mirror"
    );
    expect(unfiltered.length, `${strictEntry} must still contain a real data:-ancestor truckNumber write`).toBeGreaterThanOrEqual(1);
    const filtered = scanFile(strictEntry).filter((h) => h.kind === "written-outside-mirror");
    expect(filtered).toEqual([]);
  });

  it("G1/L3-F1/R2-F3: inline positive control — scanSource fires the exact expected kind for every known slip shape, including the widened (d) value-position subtree walk", () => {
    const cases: Array<{ label: string; snippet: string; expectedKinds: string[] }> = [
      {
        label: "where-filter (a)",
        snippet: `tx.truck.findFirst({ where: { truckNumber: "TRK-1" } } as never);`,
        expectedKinds: ["resolved-in-where"],
      },
      {
        label: "nested OR under where (a)",
        snippet: `tx.truck.findFirst({ where: { OR: [{ truckNumber: x }] } } as never);`,
        expectedKinds: ["resolved-in-where"],
      },
      {
        label: "data write outside the mirror (b)",
        snippet: `tx.driver.update({ where: { id }, data: { truckNumber: "1" } } as never);`,
        expectedKinds: ["written-outside-mirror"],
      },
      {
        label: "$executeRaw tagged template (c)",
        snippet: "tx.$executeRaw`UPDATE \"Driver\" SET \"truckNumber\" = ${v}`;",
        expectedKinds: ["raw-sql-tagged-template"],
      },
      {
        label: "$executeRawUnsafe string literal (c)",
        snippet: `tx.$executeRawUnsafe('UPDATE "Driver" SET "truckNumber" = 1');`,
        expectedKinds: ["raw-sql-unsafe-call"],
      },
      {
        label: "(d) resolving a DIFFERENT column from truckNumber's value, direct property access",
        snippet: `tx.truck.findFirst({ where: { orgId, unitNumber: driver.truckNumber ?? "" } } as never);`,
        expectedKinds: ["resolved-from-mirror"],
      },
      {
        label: "(d) resolving a DIFFERENT column from a destructured truckNumber identifier",
        snippet: `const { truckNumber } = driver; tx.truck.findFirst({ where: { unitNumber: truckNumber } } as never);`,
        expectedKinds: ["resolved-from-mirror"],
      },
      {
        label: "R2-F3 (d): a method call chained off the mirror value",
        snippet: `tx.truck.findFirst({ where: { orgId, unitNumber: driver.truckNumber?.trim() } } as never);`,
        expectedKinds: ["resolved-from-mirror"],
      },
      {
        label: "R2-F3 (d): the mirror value passed as an argument to a helper",
        snippet: `tx.truck.findFirst({ where: { orgId, unitNumber: norm(driver.truckNumber) } } as never);`,
        expectedKinds: ["resolved-from-mirror"],
      },
      {
        label: "R2-F3 (d): the mirror value inside an `in` array literal",
        snippet: `tx.truck.findFirst({ where: { orgId, unitNumber: { in: [driver.truckNumber] } } } as never);`,
        expectedKinds: ["resolved-from-mirror"],
      },
      {
        label: "R2-F3 (d): the mirror value interpolated into a template literal",
        snippet: "tx.truck.findFirst({ where: { orgId, unitNumber: `${driver.truckNumber}` } } as never);",
        expectedKinds: ["resolved-from-mirror"],
      },
    ];
    for (const { label, snippet, expectedKinds } of cases) {
      const hits = scanSource("x.ts", snippet);
      expect(hits.map((h) => h.kind).sort(), label).toEqual([...expectedKinds].sort());
    }
  });

  it("falsification-shape check: the guard stays GREEN on the surviving mirror sites (driver-audit.ts, load-types.ts, the mobile fixtures) — a guard that also flags a RENDER is one nobody would keep", () => {
    for (const relPath of [
      "src/lib/driver-audit.ts",
      "src/lib/hooks/load-types.ts",
      "src/lib/validation-drivers.ts",
      "src/app/api/drivers/route.ts",
    ]) {
      const hits = scanFile(relPath);
      expect(hits, relPath).toEqual([]);
    }
  });
});
