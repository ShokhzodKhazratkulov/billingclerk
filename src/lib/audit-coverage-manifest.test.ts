import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  OPERATOR_AUDIT_COVERAGE,
  OPERATOR_AUDIT_EXEMPTIONS,
  EXTERNAL_SYSTEM_AUDIT_CLASSIFICATIONS,
  NON_DIRECT_MUTATION_ROUTE_CLASSIFICATIONS,
} from "./audit-coverage-manifest";

const ROOT = process.cwd();

function source(relativePath: string): ts.SourceFile {
  const absolutePath = resolve(ROOT, relativePath);
  return ts.createSourceFile(
    relativePath,
    readFileSync(absolutePath, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
}

function exportsHandler(file: ts.SourceFile, method: string): boolean {
  return file.statements.some(
    (statement) =>
      ts.isFunctionDeclaration(statement) &&
      statement.name?.text === method &&
      statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
  );
}

function callsIdentifier(file: ts.SourceFile, symbol: string): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === symbol
    ) {
      found = true;
    }
    if (!found) ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function auditActions(file: ts.SourceFile): Map<string, Set<string>> {
  const actions = new Map<string, Set<string>>();
  const literalActions = (node: ts.Node): string[] => {
    const values: string[] = [];
    const collect = (candidate: ts.Node) => {
      if (ts.isStringLiteral(candidate)) values.push(candidate.text);
      else ts.forEachChild(candidate, collect);
    };
    collect(node);
    return values;
  };
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === "logAction" || node.expression.text === "logActionCritical")
    ) {
      const input = node.arguments[1];
      if (input && ts.isObjectLiteralExpression(input)) {
        const actionProperty = input.properties.find(
          (property): property is ts.PropertyAssignment =>
            ts.isPropertyAssignment(property) &&
            ts.isIdentifier(property.name) &&
            property.name.text === "action"
        );
        if (actionProperty) {
          const writerActions = actions.get(node.expression.text) ?? new Set<string>();
          for (const action of literalActions(actionProperty.initializer)) {
            writerActions.add(action);
          }
          actions.set(node.expression.text, writerActions);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return actions;
}

describe("operator mutation audit coverage manifest", () => {
  for (const entry of OPERATOR_AUDIT_COVERAGE) {
    it(`${entry.route} retains its handler, bridge, and ${entry.writer} receipt`, () => {
      const route = source(entry.routeFile);
      expect(exportsHandler(route, entry.method)).toBe(true);
      if ("routeBridge" in entry) {
        expect(callsIdentifier(route, entry.routeBridge)).toBe(true);
      }

      const owner = source(entry.auditOwnerFile);
      if (entry.writer === "logAction" || entry.writer === "logActionCritical") {
        expect(auditActions(owner).get(entry.writer)?.has(entry.action)).toBe(true);
      } else {
        expect(callsIdentifier(owner, entry.writer)).toBe(true);
        expect(owner.getFullText()).toContain(`action: "${entry.action}"`);
      }
    });
  }

  it("keeps exemptions narrow, documented, and attached to a known covered route", () => {
    const covered = OPERATOR_AUDIT_COVERAGE.map((entry) => entry.route);
    for (const exemption of OPERATOR_AUDIT_EXEMPTIONS) {
      expect(exemption.branch.length).toBeGreaterThan(20);
      expect(exemption.reason.length).toBeGreaterThan(20);
      expect(covered.some((route) => route.startsWith(exemption.route))).toBe(true);
    }
  });

  it("keeps public provider/system transport classifications tied to real handlers", () => {
    for (const entry of EXTERNAL_SYSTEM_AUDIT_CLASSIFICATIONS) {
      const route = source(entry.routeFile);
      expect(exportsHandler(route, entry.method)).toBe(true);
      expect(entry.classification.length).toBeGreaterThan(40);
    }
  });

  /**
   * `kind` is a CLOSED SET, and nothing enforced that until now.
   *
   * The census below branches on `kind === "audited-helper"` and treats every
   * other value as "classified, no audit needed, here is a reason". A typo —
   * `"audited-helepr"`, `"audited_helper"` — therefore does not fail: it falls
   * into the else branch and the route is silently exempted from the audit
   * requirement it was supposed to satisfy, with a `bridge` and an
   * `auditOwnerFile` nobody ever checks. That is the C-2 shape applied to the
   * guard itself: a classification that reads as coverage while covering
   * nothing.
   *
   * Enumerated deliberately rather than derived from the manifest — a set built
   * from the data it is checking agrees with itself by construction (the
   * "guard must read code" lesson). Adding a genuinely new kind means adding it
   * here, which is exactly the moment to ask whether it needs its own branch in
   * the census.
   */
  it("uses only known classification kinds — a typo is not an exemption", () => {
    const KNOWN_KINDS = new Set([
      // The route delegates to a helper that writes the audit receipt.
      "audited-helper",
      // Deliberate exemptions, each with its own reason on every entry:
      "public-token",
      "read-only-command",
      "read-only-preview",
      "session-or-provider",
      "product-telemetry",
      "per-viewer-receipt",
    ]);
    const unknown = NON_DIRECT_MUTATION_ROUTE_CLASSIFICATIONS.filter(
      (entry) => !KNOWN_KINDS.has(entry.kind)
    ).map((entry) => `${entry.routeFile}: ${entry.kind}`);

    expect(
      unknown,
      `Unknown classification kind(s) in NON_DIRECT_MUTATION_ROUTE_CLASSIFICATIONS. ` +
        `The census only special-cases "audited-helper"; every other value is ` +
        `treated as a documented exemption, so a MISSPELLED kind silently ` +
        `exempts its route from the audit requirement. Fix the typo, or add the ` +
        `new kind to KNOWN_KINDS here after deciding whether the census needs a ` +
        `branch for it:\n${unknown.join("\n")}`
    ).toEqual([]);

    // Every non-audited kind must still carry its reason — the thing that makes
    // it an exemption a human agreed to rather than a gap.
    for (const entry of NON_DIRECT_MUTATION_ROUTE_CLASSIFICATIONS) {
      if (entry.kind === "audited-helper") continue;
      expect(entry.reason.length, entry.routeFile).toBeGreaterThan(60);
    }
  });

  it("classifies every API mutation route and proves every audited delegation", () => {
    const mutationMethods = ["POST", "PUT", "PATCH", "DELETE"];
    const routeFiles = ts.sys
      .readDirectory(ROOT, [".ts"], ["node_modules"], ["src/app/api/**/route.ts"])
      .map((absolute) => absolute.slice(ROOT.length + 1));
    const manifestRouteFiles = new Set<string>(
      OPERATOR_AUDIT_COVERAGE.map((entry) => entry.routeFile)
    );
    const classifications = new Map<
      string,
      (typeof NON_DIRECT_MUTATION_ROUTE_CLASSIFICATIONS)[number]
    >(
      NON_DIRECT_MUTATION_ROUTE_CLASSIFICATIONS.map((entry) => [entry.routeFile, entry])
    );

    for (const routeFile of routeFiles) {
      const route = source(routeFile);
      if (!mutationMethods.some((method) => exportsHandler(route, method))) continue;
      const writesDirectly =
        callsIdentifier(route, "logAction") ||
        callsIdentifier(route, "logActionCritical");
      if (writesDirectly || manifestRouteFiles.has(routeFile)) continue;

      const classification = classifications.get(routeFile);
      expect(classification, `${routeFile} needs an audit or explicit classification`).toBeDefined();
      if (!classification) continue;
      if (classification.kind === "audited-helper") {
        expect(callsIdentifier(route, classification.bridge)).toBe(true);
        const owner = source(classification.auditOwnerFile);
        expect(
          callsIdentifier(owner, "logAction") ||
          callsIdentifier(owner, "logActionCritical")
        ).toBe(true);
      } else {
        expect(classification.reason.length).toBeGreaterThan(60);
      }
    }

    expect(new Set(NON_DIRECT_MUTATION_ROUTE_CLASSIFICATIONS.map((entry) => entry.routeFile)).size)
      .toBe(NON_DIRECT_MUTATION_ROUTE_CLASSIFICATIONS.length);
  });
});
