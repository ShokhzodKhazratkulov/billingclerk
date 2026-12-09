import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const TOOLS_DIR = join(process.cwd(), "src", "lib", "mcp", "tools");

// Positive import list: MCP tool wrappers may import registry/envelope
// contracts and pure deterministic helpers only. The registry gives handlers a
// pre-bound read capability, so the audit/RLS boundary itself stays private.
const SAFE_STATIC_IMPORTS = new Set([
  "zod",
  // The dunning outcome vocabulary + its three predicate sets. A ZERO-IMPORT
  // leaf by construction (its own doc comment forbids adding one), so it carries
  // no db/with-org/audit surface into a tool wrapper — and it is what stops the
  // MCP chase list from re-deriving "did this touch reach the broker?" with its
  // own filter, which is exactly the C-17 defect the R2 fix removed.
  "@/lib/ar-agent/outcome",
  "@/lib/ar-agent/propose",
  "@/lib/ar-agent/risk",
  "@/lib/cockpit-engine",
  // Zero-import collection timing and amount predicates; no write capability.
  "@/lib/collection-method",
  "@/lib/dashboard-metrics",
  "@/lib/date-utils",
  // Pure, client-safe Inbox vocabulary/presentation. Tool wrappers may shape
  // identifiers and labels from these, but cannot reach handlers or executors.
  "@/lib/inbox/actions/catalog",
  // Signed, tenant-bound keyset cursor over the same pure Inbox sort tuple.
  // It imports no database, auth, audit, route, or mutation capability.
  "@/lib/inbox/cursor",
  "@/lib/inbox/intelligence-display",
  "@/lib/inbox/presentation",
  "@/lib/load-money",
  // Pure deterministic reconciliation over caller-supplied evidence and the
  // already-read invoice book. No DB, auth, network, or mutation capability.
  "@/lib/mcp/billing-audit-preview",
  "@/lib/mcp/broker-dossier-shape",
  "@/lib/mcp/cash-position",
  "@/lib/mcp/cash-position-read",
  // Pure, ZERO-server-import connector vocabulary. Access context may map the
  // already-resolved grant capabilities to the user's selected access label;
  // it still receives no database, auth, or mutation surface.
  "@/lib/mcp/capabilities",
  "@/lib/mcp/customer-ar-rollup",
  "@/lib/mcp/envelope",
  "@/lib/mcp/registry",
  "@/lib/mcp/tool-definition",
  "@/lib/money",
  // Pure, ZERO-server-import payment projection. MCP tools may consume the
  // canonical open-balance formula without gaining a write/DB capability.
  "@/lib/payments/payment-view",
]);

type ModuleSyntax = "static" | "dynamic" | "require";

interface ModuleReference {
  moduleName: string;
  syntax: ModuleSyntax;
}

const NON_LITERAL_MODULE = "<non-literal module>";

function literalModuleName(expression: ts.Expression | undefined): string {
  return expression && ts.isStringLiteralLike(expression)
    ? expression.text
    : NON_LITERAL_MODULE;
}

function importedModules(source: string, fileName = "tool.ts"): ModuleReference[] {
  const references: ModuleReference[] = [];
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
        references.push({ moduleName: node.moduleSpecifier.text, syntax: "static" });
      }
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      references.push({
        moduleName: literalModuleName(node.moduleReference.expression),
        syntax: "require",
      });
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        references.push({
          moduleName: literalModuleName(node.arguments[0]),
          syntax: "dynamic",
        });
      } else if (ts.isIdentifier(node.expression) && node.expression.text === "require") {
        references.push({
          moduleName: literalModuleName(node.arguments[0]),
          syntax: "require",
        });
      } else if (
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "require"
      ) {
        references.push({
          moduleName: literalModuleName(node.arguments[0]),
          syntax: "require",
        });
      } else if (
        ts.isElementAccessExpression(node.expression) &&
        literalModuleName(node.expression.argumentExpression) === "require"
      ) {
        references.push({
          moduleName: literalModuleName(node.arguments[0]),
          syntax: "require",
        });
      }
    } else if (
      ts.isIdentifier(node) &&
      node.text === "require" &&
      !(
        ts.isCallExpression(node.parent) &&
        node.parent.expression === node
      ) &&
      !(
        ts.isPropertyAccessExpression(node.parent) &&
        node.parent.name === node
      )
    ) {
      // Aliasing (`const load = require`) is just another way to hide a later
      // mutation-bearing module load, so fail closed even before it is called.
      references.push({ moduleName: NON_LITERAL_MODULE, syntax: "require" });
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return references;
}

function isSafeImport(reference: ModuleReference): boolean {
  return (
    reference.syntax === "static" && SAFE_STATIC_IMPORTS.has(reference.moduleName)
  );
}

function toolFiles(): string[] {
  if (!existsSync(TOOLS_DIR)) return [];
  return readdirSync(TOOLS_DIR, { recursive: true })
    .map(String)
    .filter(
      (name) =>
        /\.[cm]?[jt]sx?$/.test(name) &&
        !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(name)
    )
    .map((name) => join(TOOLS_DIR, name));
}

describe("MCP tool import guard", () => {
  it("allows only the explicit read facade and pure static dependencies", () => {
    const references = importedModules(
      [
        'import { z } from "zod";',
        'import { listEnvelope } from "@/lib/mcp/envelope";',
        'import type { McpToolContext } from "@/lib/mcp/registry";',
        'import { markPaidTx } from "@/lib/financials/mark-paid";',
      ].join("\n")
    );

    expect(references.filter((reference) => !isSafeImport(reference))).toEqual([
      { moduleName: "@/lib/financials/mark-paid", syntax: "static" },
    ]);
  });

  it("rejects every direct mutation, Prisma, RLS, audit, and route capability", () => {
    const references = importedModules(
      [
        'import type { Prisma } from "@prisma/client";',
        'import prisma from "@/lib/db";',
        'import { withOrg } from "@/lib/with-org";',
        'import { logAction } from "@/lib/audit";',
        'import { upsertCustomer } from "@/lib/customer";',
        'import { PUT } from "@/app/api/loads/route";',
      ].join("\n")
    );

    expect(references.every((reference) => !isSafeImport(reference))).toBe(true);
    expect(references.map((reference) => reference.moduleName)).toEqual([
      "@prisma/client",
      "@/lib/db",
      "@/lib/with-org",
      "@/lib/audit",
      "@/lib/customer",
      "@/app/api/loads/route",
    ]);
  });

  it("fails closed on dynamic import(), require(), and non-literal module loads", () => {
    const references = importedModules(
      [
        'const hidden = import("@/lib/loads/update");',
        'const legacy = require("@/app/api/loads/route");',
        'const moduleEscape = module.require("@/lib/db");',
        'const globalEscape = globalThis["require"]("@/lib/with-org");',
        "const aliasedRequire = require;",
        "const computed = import(moduleName);",
        'const hiddenReadBoundary = import("@/lib/mcp/read-context");',
      ].join("\n")
    );

    expect(references).toEqual([
      { moduleName: "@/lib/loads/update", syntax: "dynamic" },
      { moduleName: "@/app/api/loads/route", syntax: "require" },
      { moduleName: "@/lib/db", syntax: "require" },
      { moduleName: "@/lib/with-org", syntax: "require" },
      { moduleName: NON_LITERAL_MODULE, syntax: "require" },
      { moduleName: NON_LITERAL_MODULE, syntax: "dynamic" },
      { moduleName: "@/lib/mcp/read-context", syntax: "dynamic" },
    ]);
    expect(references.every((reference) => !isSafeImport(reference))).toBe(true);
  });

  it("keeps every production tool on the reviewed import surface", () => {
    const offenders = toolFiles().flatMap((file) =>
      importedModules(readFileSync(file, "utf8"), file)
        .filter((reference) => !isSafeImport(reference))
        .map(
          (reference) =>
            `${relative(process.cwd(), file)} -> ${reference.syntax}:${reference.moduleName}`
        )
    );
    expect(offenders).toEqual([]);
  });
});
