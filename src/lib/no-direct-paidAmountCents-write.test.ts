/**
 * no-direct-paidAmountCents-write.test.ts
 *
 * Repo-wide guard (C-30): asserts that no production module in src/ or scripts/ directly
 * assigns paidAmountCents or writeOffCents, except the canonical runtime writer
 * payments/recompute-paid.ts and the exact one-time ACC-1 deployment reconciler.
 * Every request path delegates through the append-only ledger in the same PR;
 * the release-only exception is owner-gated, acknowledgement-gated, and removed
 * from the runtime bundle.
 *
 * Uses the TypeScript AST to follow mutation data objects, identifiers and
 * spreads. Read selects, DTOs and type declarations are not false positives.
 * Falsification tests prove direct, nested and raw-SQL writes are detected.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import * as path from "node:path";
import ts from "typescript";

const SRC_ROOT = path.join(process.cwd(), "src");
const SCRIPTS_ROOT = path.join(process.cwd(), "scripts");
const SCAN_ROOTS = [SRC_ROOT, SCRIPTS_ROOT] as const;
const SINGLE_WRITER_REL = "lib/payments/recompute-paid.ts";
const SINGLE_WRITER = path.join(SRC_ROOT, SINGLE_WRITER_REL);
const RELEASE_RECONCILER = path.join(
  SCRIPTS_ROOT,
  "acc1-reconcile-payment-cache.mts",
);
const ALLOWED_CACHE_WRITERS = new Set([SINGLE_WRITER, RELEASE_RECONCILER]);

function stripCommentsAndStrings(source: string): string {
  let s = source.replace(/\/\*[\s\S]*?\*\//g, " ");
  s = s.replace(/\/\/[^\n]*/g, " ");
  s = s.replace(/`[^`]*`/g, '""');
  s = s.replace(/"(?:[^"\\]|\\.)*"/g, '""');
  s = s.replace(/'(?:[^'\\]|\\.)*'/g, "''");
  return s;
}

function* walkTs(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory() && !entry.startsWith(".") && entry !== "node_modules") {
      yield* walkTs(full);
    } else if (
      stat.isFile() &&
      /\.(?:[cm]?[jt]sx?)$/.test(entry) &&
      !entry.endsWith(".d.ts")
    ) {
      yield full;
    }
  }
}

function hasDirectCacheWrite(stripped: string): boolean {
  return /paidAmountCents\s*:/.test(stripped) ||
         /writeOffCents\s*:/.test(stripped);
}

const CACHE_FIELDS = new Set(["paidAmountCents", "writeOffCents"]);
const MUTATION_METHODS = new Set(["create", "createMany", "update", "updateMany", "upsert"]);

function propertyName(node: ts.PropertyName): string | null {
  if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node)) {
    return node.text;
  }
  if (
    ts.isComputedPropertyName(node) &&
    (ts.isStringLiteral(node.expression) || ts.isNoSubstitutionTemplateLiteral(node.expression))
  ) {
    return node.expression.text;
  }
  return null;
}

function sourceWritesCache(filePath: string, source: string): boolean {
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith(".tsx")
      ? ts.ScriptKind.TSX
      : filePath.endsWith(".jsx")
        ? ts.ScriptKind.JSX
        : /\.[cm]?js$/.test(filePath)
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS,
  );
  const assignments = new Map<string, ts.Expression[]>();
  const remember = (name: string, expression: ts.Expression) => {
    assignments.set(name, [...(assignments.get(name) ?? []), expression]);
  };
  const collect = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      remember(node.name.text, node.initializer);
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      remember(node.left.text, node.right);
    }
    ts.forEachChild(node, collect);
  };
  collect(sourceFile);

  const unwrap = (expression: ts.Expression): ts.Expression => {
    if (
      ts.isParenthesizedExpression(expression) ||
      ts.isAsExpression(expression) ||
      ts.isTypeAssertionExpression(expression) ||
      ts.isSatisfiesExpression(expression) ||
      ts.isNonNullExpression(expression)
    ) return unwrap(expression.expression);
    return expression;
  };

  const member = (expression: ts.Expression): {
    receiver: ts.Expression;
    name: string;
  } | null => {
    const value = unwrap(expression);
    if (ts.isPropertyAccessExpression(value)) {
      return { receiver: value.expression, name: value.name.text };
    }
    if (
      ts.isElementAccessExpression(value) &&
      value.argumentExpression &&
      (ts.isStringLiteral(value.argumentExpression) ||
        ts.isNoSubstitutionTemplateLiteral(value.argumentExpression))
    ) {
      return { receiver: value.expression, name: value.argumentExpression.text };
    }
    return null;
  };

  const targetsFinancials = (
    expression: ts.Expression,
    seen = new Set<ts.Node>(),
  ): boolean => {
    const value = unwrap(expression);
    if (seen.has(value)) return false;
    seen.add(value);
    if (ts.isIdentifier(value)) {
      return (assignments.get(value.text) ?? [])
        .some((assigned) => targetsFinancials(assigned, seen));
    }
    const part = member(value);
    if (!part) return false;
    return ["financials", "load"].includes(part.name) ||
      targetsFinancials(part.receiver, seen);
  };

  const sourceText = (
    expression: ts.Expression,
    seen = new Set<ts.Node>(),
  ): string => {
    const value = unwrap(expression);
    if (seen.has(value)) return "";
    seen.add(value);
    if (
      ts.isStringLiteral(value) ||
      ts.isNoSubstitutionTemplateLiteral(value) ||
      ts.isTemplateExpression(value)
    ) return value.getText(sourceFile);
    if (ts.isIdentifier(value)) {
      return (assignments.get(value.text) ?? [])
        .map((assigned) => sourceText(assigned, seen))
        .join("\n");
    }
    if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return `${sourceText(value.left, seen)}${sourceText(value.right, seen)}`;
    }
    if (ts.isConditionalExpression(value)) {
      return `${sourceText(value.whenTrue, seen)}\n${sourceText(value.whenFalse, seen)}`;
    }
    return "";
  };

  const inspectValue = (expression: ts.Expression, seen = new Set<ts.Node>()): boolean => {
    if (seen.has(expression)) return false;
    seen.add(expression);
    if (
      ts.isParenthesizedExpression(expression) ||
      ts.isAsExpression(expression) ||
      ts.isTypeAssertionExpression(expression) ||
      ts.isSatisfiesExpression(expression) ||
      ts.isNonNullExpression(expression)
    ) return inspectValue(expression.expression, seen);
    if (ts.isIdentifier(expression)) {
      return (assignments.get(expression.text) ?? []).some((value) => inspectValue(value, seen));
    }
    if (ts.isObjectLiteralExpression(expression)) {
      return expression.properties.some((property) => {
        if (ts.isSpreadAssignment(property)) return inspectValue(property.expression, seen);
        if (ts.isShorthandPropertyAssignment(property)) {
          return (assignments.get(property.name.text) ?? [])
            .some((value) => inspectValue(value, seen));
        }
        if (!ts.isPropertyAssignment(property)) return false;
        const name = propertyName(property.name);
        return (name !== null && CACHE_FIELDS.has(name)) || inspectValue(property.initializer, seen);
      });
    }
    if (ts.isArrayLiteralExpression(expression)) {
      return expression.elements.some((element) =>
        ts.isExpression(element) && inspectValue(element, seen)
      );
    }
    if (ts.isConditionalExpression(expression)) {
      return inspectValue(expression.whenTrue, seen) || inspectValue(expression.whenFalse, seen);
    }
    if (ts.isBinaryExpression(expression)) {
      return inspectValue(expression.left, seen) || inspectValue(expression.right, seen);
    }
    return false;
  };

  const inspectMutationArgument = (
    expression: ts.Expression,
    method: string,
    seen = new Set<ts.Node>(),
  ): boolean => {
    if (seen.has(expression)) return false;
    seen.add(expression);
    if (ts.isIdentifier(expression)) {
      return (assignments.get(expression.text) ?? [])
        .some((value) => inspectMutationArgument(value, method, seen));
    }
    if (!ts.isObjectLiteralExpression(expression)) return false;
    const roots = method === "upsert" ? new Set(["create", "update"]) : new Set(["data"]);
    return expression.properties.some((property) => {
      if (ts.isSpreadAssignment(property)) {
        return inspectMutationArgument(property.expression, method, seen);
      }
      if (!ts.isPropertyAssignment(property)) return false;
      const name = propertyName(property.name);
      return name !== null && roots.has(name) && inspectValue(property.initializer);
    });
  };

  let found = false;
  const visit = (node: ts.Node) => {
    if (found) return;
    if (ts.isCallExpression(node)) {
      const part = member(node.expression);
      if (
        part &&
        MUTATION_METHODS.has(part.name) &&
        targetsFinancials(part.receiver) &&
        node.arguments[0] &&
        inspectMutationArgument(node.arguments[0], part.name)
      ) {
        found = true;
        return;
      }

      const rawMethod = part?.name ?? "";
      const isPrismaRaw = /^\$(?:execute|query)Raw(?:Unsafe)?$/.test(rawMethod);
      const isGenericSqlQuery = rawMethod === "query";
      const sql = node.arguments.map((argument) => sourceText(argument)).join("\n");
      if (
        (isPrismaRaw || isGenericSqlQuery) &&
        /(?:UPDATE\s+"?Financials"?|INSERT\s+INTO\s+"?Financials"?)[\s\S]*?(?:paidAmountCents|writeOffCents)/i
          .test(sql)
      ) {
        found = true;
        return;
      }
    }
    if (ts.isTaggedTemplateExpression(node)) {
      const part = member(node.tag);
      if (
        part &&
        /^\$(?:execute|query)Raw$/.test(part.name) &&
        /(?:UPDATE\s+"?Financials"?|INSERT\s+INTO\s+"?Financials"?)[\s\S]*?(?:paidAmountCents|writeOffCents)/i
          .test(node.template.getText(sourceFile))
      ) {
        found = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

describe("no-direct-paidAmountCents-write guard (C-30)", () => {
  it("no production module writes payment caches outside the runtime writer and release reconciler", () => {
    const newViolators: string[] = [];

    for (const root of SCAN_ROOTS) {
      for (const filePath of walkTs(root)) {
        if (ALLOWED_CACHE_WRITERS.has(filePath)) continue;
        if (/\.(?:test|fixture)\.(?:[cm]?[jt]sx?)$/.test(filePath)) continue;

        const rel = path.relative(process.cwd(), filePath);
        const source = readFileSync(filePath, "utf8");
        if (sourceWritesCache(filePath, source)) {
          newViolators.push(rel);
        }
      }
    }

    expect(
      newViolators,
      "Direct payment-cache writes found outside the runtime writer and exact release reconciler"
    ).toEqual([]);
  });

  it("fires on direct and nested mutation writers (falsification)", () => {
    expect(sourceWritesCache(
      "direct.ts",
      "tx.financials.update({ data: { paidAmountCents: amount } })",
    )).toBe(true);
    expect(sourceWritesCache("nested.ts", [
      "const patch = { paidAmountCents: amount };",
      "const common = { ...patch };",
      "tx.load.update({ data: { financials: { update: common } } });",
    ].join("\n"))).toBe(true);
    expect(sourceWritesCache("aliased.ts", [
      "const ledgerCache = tx.financials;",
      "ledgerCache.update({ data: { ['paidAmountCents']: amount } });",
    ].join("\n"))).toBe(true);
    expect(sourceWritesCache("computed.ts", [
      "const model = tx['financials'];",
      "model['updateMany']({ data: { writeOffCents: amount } });",
    ].join("\n"))).toBe(true);
  });

  it("fires on a raw SQL writer (falsification)", () => {
    expect(sourceWritesCache(
      "raw.ts",
      'tx.$executeRaw`UPDATE "Financials" SET "writeOffCents" = amount`',
    )).toBe(true);
    expect(sourceWritesCache(
      "pg-client.ts",
      'await client.query(`UPDATE "Financials" SET "paidAmountCents"=$1`, [amount])',
    )).toBe(true);
    expect(sourceWritesCache("indirect-sql.ts", [
      'const statement = `UPDATE "Financials" SET "writeOffCents"=$1`;',
      "await client.query(statement, [amount]);",
    ].join("\n"))).toBe(true);
  });

  it("keeps the exact release reconciler fail-closed and visibly exceptional", () => {
    const source = readFileSync(RELEASE_RECONCILER, "utf8");
    expect(sourceWritesCache(RELEASE_RECONCILER, source)).toBe(true);
    expect(source).toContain("process.env.ACC1_DATABASE_URL");
    expect(source).toContain("--ack=ACC1_CACHE_TO_LEDGER");
    expect(source).toContain("--ack-old-deployment-drained=ACC1_OLD_DEPLOYMENT_DRAINED");
    expect(source).toContain("rolsuper OR r.rolbypassrls");
  });

  it("ignores read selects, DTOs, comments, strings, and type declarations", () => {
    expect(sourceWritesCache("reads.ts", [
      "interface Row { paidAmountCents: number | null }",
      "const rows = tx.financials.findMany({ select: { paidAmountCents: true } });",
      "const dto = { paidAmountCents: row.paidAmountCents };",
      "// writeOffCents: comment only",
      'const message = "paidAmountCents: display label";',
    ].join("\n"))).toBe(false);

    // Proves why the AST guard replaced the broad property-name regex.
    expect(hasDirectCacheWrite(stripCommentsAndStrings("const dto = { paidAmountCents: value };")))
      .toBe(true);
  });

  it("the four measured legacy writers are fully rewired", () => {
    for (const rel of [
      "app/api/loads/route.ts",
      "lib/financials/mark-paid.ts",
      "lib/loads/create.ts",
      "lib/telegram/bot.ts",
    ]) {
      const filePath = path.join(SRC_ROOT, rel);
      expect(sourceWritesCache(filePath, readFileSync(filePath, "utf8")), rel).toBe(false);
    }
  });
});
