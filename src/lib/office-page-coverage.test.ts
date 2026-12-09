import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

// These pages have a different credential/self-service boundary or contain
// public product/legal information. All future pages default to office-only,
// including nested documents and print views.
const NON_OFFICE_PAGES = new Set([
  "login/page.tsx", "accept-invite/page.tsx", "tma/page.tsx",
  "mcp/consent/page.tsx", "driver/page.tsx",
  "about/page.tsx", "privacy/page.tsx", "terms/page.tsx",
]);

function pages(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? pages(path) : entry.name === "page.tsx" ? [path] : [];
  });
}

it("checks every office page on the server before rendering or fetching data", () => {
  const root = join(process.cwd(), "src/app");
  const allPages = pages(root);
  const seen = new Set(allPages.map((path) => relative(root, path)));
  for (const path of NON_OFFICE_PAGES) expect(seen.has(path), path).toBe(true);
  const officePages = allPages.filter((path) => !NON_OFFICE_PAGES.has(relative(root, path)));
  expect(officePages.length).toBeGreaterThan(25);
  for (const path of officePages) {
    const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const fn = source.statements.find((node): node is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(node) && Boolean(node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)));
    expect(source.statements.some((node) => ts.isExpressionStatement(node) &&
      ts.isStringLiteral(node.expression) && node.expression.text === "use client"), path).toBe(false);
    const first = fn?.body?.statements[0];
    expect(first?.getText(), path).toBe("await requireOfficePage();");
    expect(source.statements.some((node) => ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === "@/lib/require-office-page"), path).toBe(true);
  }
});

it("limits the all-member resolver to native context and explicit self/page boundaries", () => {
  const allowed = new Set([
    "lib/require-auth.ts", "lib/mobile/context.ts", "app/api/me/route.ts",
    "lib/require-office-page.ts", "app/driver/page.tsx",
  ]);
  const root = join(process.cwd(), "src");
  function walk(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { walk(path); continue; }
      if (!/\.tsx?$/.test(entry.name) || /\.(test|fixture)\./.test(entry.name)) continue;
      const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
      for (const node of source.statements) {
        if (!ts.isImportDeclaration(node)) continue;
        const bindings = node.importClause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings) && bindings.elements.some((element) =>
          (element.propertyName ?? element.name).text === "requireMemberSession")) {
          expect(allowed.has(relative(root, path)), path).toBe(true);
        }
      }
    }
  }
  walk(root);
});
