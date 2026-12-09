import { builtinModules } from "node:module";
import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SOURCE_ROOT = resolve(process.cwd(), "src");
const TMA_CORE_ROOT = join(SOURCE_ROOT, "lib/tma/core");
const TMA_PLATFORM_ROOT = join(SOURCE_ROOT, "lib/tma/platform");
const TMA_CLIENT_ENTRY = join(SOURCE_ROOT, "app/tma/page.tsx");
const GLOBAL_PROVIDERS_ENTRY = join(SOURCE_ROOT, "app/providers.tsx");
const TMA_TOKEN_SOURCE = join(TMA_CORE_ROOT, "tokens.ts");
const TMA_PORTAL_WRITER = join(
  TMA_PLATFORM_ROOT,
  "portal-theme-writer.ts"
);
// Phase 1 removed the hand-rolled bridge: every Telegram global access now
// lives under platform/, so the boundary holds with no exceptions.
const SOURCE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mts",
  ".cts",
  ".mjs",
  ".cjs",
] as const;
const SOURCE_EXTENSION_SET = new Set<string>(SOURCE_EXTENSIONS);
const NODE_BUILTINS = new Set(
  builtinModules.flatMap((name) => [name, `node:${name}`])
);
const SERVER_PACKAGES = [
  "server-only",
  "@prisma/client",
  "prisma",
  "pg",
  "postgres",
  "mysql2",
  "better-sqlite3",
] as const;
const CLIENT_PACKAGE_PREFIXES = [
  "react",
  "react-dom",
  "next/image",
  "@tanstack/react-query",
  "@phosphor-icons/react",
  "lucide-react",
  "tailwind-merge",
  "clsx",
] as const;

interface ModuleReference {
  specifier: string | null;
  runtime: boolean;
  kind: "static" | "dynamic" | "require";
}

async function sourceFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(root, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      if (
        SOURCE_EXTENSION_SET.has(extname(entry.name)) &&
        !entry.name.includes(".test.") &&
        !entry.name.includes(".spec.")
      ) {
        return [path];
      }
      return [];
    })
  );
  return nested.flat();
}

function textSpecifier(node: ts.Expression | undefined): string | null {
  if (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) {
    return node.text;
  }
  return null;
}

function importClauseIsTypeOnly(clause: ts.ImportClause | undefined): boolean {
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  if (clause.name || !clause.namedBindings || ts.isNamespaceImport(clause.namedBindings)) {
    return false;
  }
  return clause.namedBindings.elements.every((element) => element.isTypeOnly);
}

function exportClauseIsTypeOnly(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly) return true;
  return Boolean(
    node.exportClause &&
      ts.isNamedExports(node.exportClause) &&
      node.exportClause.elements.length > 0 &&
      node.exportClause.elements.every((element) => element.isTypeOnly)
  );
}

function moduleReferences(file: string, source: string): ModuleReference[] {
  const scriptKind = file.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : file.endsWith(".jsx")
      ? ts.ScriptKind.JSX
      : file.endsWith(".js") ||
          file.endsWith(".mjs") ||
          file.endsWith(".cjs")
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind
  );
  const references: ModuleReference[] = [];

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node)) {
      references.push({
        specifier: textSpecifier(node.moduleSpecifier),
        runtime: !importClauseIsTypeOnly(node.importClause),
        kind: "static",
      });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      references.push({
        specifier: textSpecifier(node.moduleSpecifier),
        runtime: !exportClauseIsTypeOnly(node),
        kind: "static",
      });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      references.push({
        specifier: textSpecifier(node.moduleReference.expression),
        runtime: !node.isTypeOnly,
        kind: "static",
      });
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire =
        ts.isIdentifier(node.expression) && node.expression.text === "require";
      if (isDynamicImport || isRequire) {
        references.push({
          specifier: textSpecifier(node.arguments[0]),
          runtime: true,
          kind: isRequire ? "require" : "dynamic",
        });
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return references;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function resolveLocalImport(
  fromFile: string,
  specifier: string
): Promise<string | null | undefined> {
  const base = specifier.startsWith("@/")
    ? join(SOURCE_ROOT, specifier.slice(2))
    : specifier.startsWith(".")
      ? resolve(dirname(fromFile), specifier)
      : null;
  if (!base) return null;

  const extension = extname(base);
  if (extension && !SOURCE_EXTENSION_SET.has(extension)) {
    return undefined;
  }

  const candidates = extension
    ? [base]
    : [
        ...SOURCE_EXTENSIONS.map((candidateExtension) => `${base}${candidateExtension}`),
        ...SOURCE_EXTENSIONS.map((candidateExtension) =>
          join(base, `index${candidateExtension}`)
        ),
      ];
  for (const candidate of candidates) {
    if (await isFile(candidate)) return candidate;
  }
  return undefined;
}

function isServerPackage(specifier: string): boolean {
  return (
    NODE_BUILTINS.has(specifier) ||
    specifier === "next/server" ||
    specifier === "next/headers" ||
    SERVER_PACKAGES.some(
      (name) => specifier === name || specifier.startsWith(`${name}/`)
    )
  );
}

function isReviewedClientPackage(specifier: string): boolean {
  return CLIENT_PACKAGE_PREFIXES.some(
    (name) => specifier === name || specifier.startsWith(`${name}/`)
  );
}

function isServerPath(path: string): boolean {
  const normalized = path.split(sep).join("/");
  return (
    normalized.includes("/src/app/api/") ||
    normalized.includes("/src/server/") ||
    normalized.includes("/src/lib/server/") ||
    /\/src\/lib\/(?:db|auth)(?:\/|\.|$)/u.test(normalized) ||
    normalized.includes("/prisma/")
  );
}

function executableBrowserGlobals(file: string, source: string): string[] {
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const globals = new Set<string>();

  function visit(node: ts.Node): void {
    if (
      ts.isIdentifier(node) &&
      (node.text === "window" || node.text === "document" || node.text === "navigator")
    ) {
      globals.add(node.text);
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return [...globals];
}

function hasUseClientDirective(file: string, source: string): boolean {
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  return sourceFile.statements.some(
    (statement) =>
      ts.isExpressionStatement(statement) &&
      ts.isStringLiteral(statement.expression) &&
      statement.expression.text === "use client"
  );
}

function accessesTelegramGlobal(file: string, source: string): boolean {
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  let found = false;

  function visit(node: ts.Node): void {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "window" &&
      node.name.text === "Telegram"
    ) {
      found = true;
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return found;
}

describe("TMA portable architecture boundaries", () => {
  it("keeps core free of React, DOM, Next.js, CSS, Telegram, and platform imports", async () => {
    const failures: string[] = [];
    for (const file of await sourceFiles(TMA_CORE_ROOT)) {
      const source = await readFile(file, "utf8");
      const fileLabel = relative(process.cwd(), file);
      for (const global of executableBrowserGlobals(file, source)) {
        failures.push(`${fileLabel}: browser global ${global}`);
      }
      if (hasUseClientDirective(file, source)) failures.push(`${fileLabel}: use client`);

      for (const reference of moduleReferences(file, source)) {
        if (!reference.specifier) {
          failures.push(`${fileLabel}: non-static ${reference.kind} specifier`);
          continue;
        }
        const resolved = await resolveLocalImport(file, reference.specifier);
        if (
          /^(react(?:-dom)?(?:\/|$)|next(?:\/|$)|@telegram-apps\/)/u.test(
            reference.specifier
          ) ||
          isServerPackage(reference.specifier) ||
          /\.css$/u.test(reference.specifier) ||
          (resolved && resolved.startsWith(`${TMA_PLATFORM_ROOT}${sep}`))
        ) {
          failures.push(`${fileLabel}: ${reference.specifier}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it("walks the real TMA client graph and finds no server dependency", async () => {
    const queue = [TMA_CLIENT_ENTRY];
    const visited = new Set<string>();
    const failures: string[] = [];

    while (queue.length > 0) {
      const file = queue.shift();
      if (!file || visited.has(file)) continue;
      visited.add(file);
      const source = await readFile(file, "utf8");
      const fileLabel = relative(process.cwd(), file);

      for (const reference of moduleReferences(file, source)) {
        if (!reference.runtime) continue;
        if (!reference.specifier) {
          failures.push(`${fileLabel}: non-static ${reference.kind} specifier`);
          continue;
        }
        if (isServerPackage(reference.specifier)) {
          failures.push(`${fileLabel}: server package ${reference.specifier}`);
          continue;
        }
        const resolved = await resolveLocalImport(file, reference.specifier);
        if (resolved === null) {
          if (!isReviewedClientPackage(reference.specifier)) {
            failures.push(
              `${fileLabel}: unreviewed client package ${reference.specifier}`
            );
          }
          continue;
        }
        if (resolved === undefined) {
          if (!extname(reference.specifier)) {
            failures.push(`${fileLabel}: unresolved ${reference.specifier}`);
          }
          continue;
        }
        if (isServerPath(resolved)) {
          failures.push(
            `${fileLabel}: server path ${relative(process.cwd(), resolved)}`
          );
          continue;
        }
        queue.push(resolved);
      }
    }

    expect(visited.size).toBeGreaterThan(20);
    expect(failures).toEqual([]);
  });

  it("keeps TMA token data and its DOM writer out of global Providers", async () => {
    const queue = [GLOBAL_PROVIDERS_ENTRY];
    const visited = new Set<string>();

    while (queue.length > 0) {
      const file = queue.shift();
      if (!file || visited.has(file)) continue;
      visited.add(file);
      const source = await readFile(file, "utf8");
      for (const reference of moduleReferences(file, source)) {
        if (!reference.runtime || !reference.specifier) continue;
        const resolved = await resolveLocalImport(file, reference.specifier);
        if (resolved) queue.push(resolved);
      }
    }

    expect(visited.has(TMA_TOKEN_SOURCE)).toBe(false);
    expect(visited.has(TMA_PORTAL_WRITER)).toBe(false);
  });

  it("contains Telegram SDK/global access inside the platform boundary", async () => {
    const failures: string[] = [];
    const files = await sourceFiles(SOURCE_ROOT);
    const sourceEntries = await Promise.all(
      files.map(async (file) => ({ file, source: await readFile(file, "utf8") }))
    );
    for (const { file, source } of sourceEntries) {
      if (
        !source.includes("Telegram") &&
        !source.includes("@telegram-apps/")
      ) {
        continue;
      }
      const inPlatform = file.startsWith(`${TMA_PLATFORM_ROOT}${sep}`);
      for (const reference of moduleReferences(file, source)) {
        if (
          reference.specifier?.startsWith("@telegram-apps/") &&
          !inPlatform
        ) {
          failures.push(`${relative(process.cwd(), file)}: ${reference.specifier}`);
        }
      }
      if (accessesTelegramGlobal(file, source) && !inPlatform) {
        failures.push(`${relative(process.cwd(), file)}: window.Telegram`);
      }
    }
    expect(failures).toEqual([]);
  });
});
