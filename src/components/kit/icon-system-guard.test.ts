import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import packageJson from "../../../package.json";

const repoRoot = resolve(process.cwd());
const srcRoot = join(repoRoot, "src");

// These are separately shipped portable/mobile surfaces. Every ordinary
// desktop Command surface, including Board, DataTable, and Email, is subject
// to the zero-direct-import contract.
const PHOSPHOR_CARVE_OUTS = [
  "src/app/inspections/",
  "src/app/tma/",
  "src/components/inspect/",
  "src/components/tma/",
  "src/lib/tma/",
] as const;

function sourceFiles(directory: string, out: string[] = []): string[] {
  for (const entry of readdirSync(directory)) {
    const fullPath = join(directory, entry);
    if (statSync(fullPath).isDirectory()) sourceFiles(fullPath, out);
    else if ([".ts", ".tsx"].includes(extname(fullPath))) out.push(fullPath);
  }
  return out;
}

const ICON_VENDOR_MODULES = new Set([
  "@ant-design/icons",
  "@hugeicons/core-free-icons",
  "@hugeicons/react",
  "@phosphor-icons/react",
]);

function directDesktopIconVendorImports(): string[] {
  const violations: string[] = [];

  for (const file of sourceFiles(srcRoot)) {
    const relativePath = relative(repoRoot, file);
    if (relativePath === "src/components/kit/icons.tsx") continue;
    if (PHOSPHOR_CARVE_OUTS.some((prefix) => relativePath.startsWith(prefix))) {
      continue;
    }

    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );

    for (const statement of source.statements) {
      if (
        ts.isImportDeclaration(statement) &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        ICON_VENDOR_MODULES.has(statement.moduleSpecifier.text)
      ) {
        const { line } = source.getLineAndCharacterOfPosition(
          statement.getStart(source)
        );
        violations.push(`${relativePath}:${line + 1}`);
      }
    }
  }

  return violations.sort();
}

describe("desktop TMS icon-system boundary", () => {
  it("declares the free Hugeicons renderer and icon set as direct dependencies", () => {
    expect(packageJson.dependencies["@hugeicons/react"]).toMatch(/^\^1\./);
    expect(packageJson.dependencies["@hugeicons/core-free-icons"]).toMatch(/^\^4\./);
    expect("@ant-design/icons" in packageJson.dependencies).toBe(false);
  });

  it("routes every desktop icon through the shared semantic adapter", () => {
    expect(directDesktopIconVendorImports()).toEqual([]);
  });
});
