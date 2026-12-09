import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import baseline from "../../antd-migration-baseline.json";
import packageJson from "../../package.json";

/**
 * Final Ant Design migration ratchet.
 *
 * This intentionally scans every TS/TSX source file, including kit and TMA.
 * Earlier versions counted only an enumerated subset of `ui/*` import paths
 * and excluded the wrapper directory itself, which allowed real Radix/CVA/
 * TanStack debt to remain while the numeric ratchet still passed. At the P9
 * end state there is no legitimate direct legacy import in application source:
 * TMA and editor carve-outs use local native controls. There is no retained
 * desktop compatibility-widget package: command search uses the Ant-native
 * kit boundary too.
 */
const repoRoot = resolve(process.cwd());
const srcRoot = join(repoRoot, "src");
const retiredUiRoot = join(srcRoot, "components", "ui");
const retiredNativeDesktopTable = join(
  srcRoot,
  "components",
  "kit",
  "table.tsx"
);
const datePickerAdapter = "src/components/kit/date-picker.tsx";
const NATIVE_CONTROL_CARVE_OUTS = [
  "src/app/tma/",
  "src/components/inspect/",
  "src/components/tma/",
  "src/components/email/email-rich-editor.tsx",
  "src/components/kit/input.tsx",
  "src/components/kit/select.tsx",
  "src/components/kit/signature-pad.tsx",
  "src/components/kit/switch.tsx",
] as const;

/**
 * Native buttons that are semantics the Ant Button widget does not model:
 * selectable cards/list rows, chart drill points, drag handles, disclosure
 * rows, emergency error fallback, and dormant adapter fallback triggers.
 * New files and count growth fail the ratchet; replacing one tightens it.
 */
const NATIVE_BUTTON_MAX_BY_FILE: Readonly<Record<string, number>> = {
  "src/app/global-error.tsx": 1,
  "src/components/ar-aging-bar.tsx": 2,
  "src/components/billing-pipeline.tsx": 1,
  "src/components/contact-book.tsx": 1,
  "src/components/dashboard-analysis.tsx": 1,
  "src/components/dispatch-inline.tsx": 2,
  "src/components/dispatch-week-day-cell.tsx": 1,
  "src/components/drivers-section.tsx": 1,
  "src/components/email/email-ai-panel.tsx": 1,
  "src/components/email/email-compose-dialog.tsx": 1,
  "src/components/email/email-polish-suggestions.tsx": 1,
  "src/components/email/email-sidebar.tsx": 2,
  "src/components/email/email-thread-pane.tsx": 1,
  "src/components/kit/data-table/columns.tsx": 1,
  "src/components/kit/dialog.tsx": 1,
  "src/components/kit/dropdown-menu.tsx": 1,
  "src/components/kit/popover.tsx": 1,
  "src/components/kit/tooltip.tsx": 1,
  "src/components/load-drawer-section-nav.tsx": 1,
  // Selectable conversation row — same "list row Ant's Button doesn't model"
  // semantic as email-thread-pane.tsx's EmailThreadRow (one native <button>
  // template rendered once per conversation via .map(), not one per row).
  "src/components/operations-inbox/conversation-list.tsx": 1,
  "src/components/overdue-call-list.tsx": 1,
  "src/components/payments-board-rows.tsx": 3,
};

const RETIRED_PACKAGES = [
  "@tanstack/react-table",
  "@tanstack/react-virtual",
  "@types/leaflet",
  "class-variance-authority",
  "cmdk",
  "framer-motion",
  "leaflet",
  "radix-ui",
  "react-day-picker",
  "react-leaflet",
  "shadcn",
  "sonner",
  "tw-animate-css",
] as const;

const FORBIDDEN_IMPORTS = [
  /from\s+["']@\/components\/ui(?:\/[^"']*)?["']/,
  /import\s*\(\s*["']@\/components\/ui(?:\/[^"']*)?["']\s*\)/,
  /require\s*\(\s*["']@\/components\/ui(?:\/[^"']*)?["']\s*\)/,
  /from\s+["']radix-ui["']/,
  /from\s+["']@radix-ui\//,
  /from\s+["']react-day-picker["']/,
  /from\s+["']sonner["']/,
  /from\s+["']class-variance-authority["']/,
  /from\s+["']cmdk["']/,
  /from\s+["']framer-motion["']/,
  /from\s+["']@tanstack\/react-table["']/,
  /from\s+["']@tanstack\/react-virtual["']/,
] as const;

function sourceFiles(directory: string, out: string[] = []): string[] {
  for (const entry of readdirSync(directory)) {
    const fullPath = join(directory, entry);
    const stats = statSync(fullPath);
    if (stats.isDirectory()) {
      sourceFiles(fullPath, out);
    } else if ([".ts", ".tsx"].includes(extname(fullPath))) {
      out.push(fullPath);
    }
  }
  return out;
}

function legacyImporters(): string[] {
  return sourceFiles(srcRoot)
    .filter((file) =>
      FORBIDDEN_IMPORTS.some((pattern) =>
        pattern.test(readFileSync(file, "utf8"))
      )
    )
    .map((file) => relative(repoRoot, file))
    .sort();
}

function matchingSourceFiles(pattern: RegExp): string[] {
  return sourceFiles(srcRoot)
    .filter((file) => pattern.test(readFileSync(file, "utf8")))
    .map((file) => relative(repoRoot, file))
    .sort();
}

function staticAttribute(
  node: ts.JsxOpeningLikeElement,
  name: string
): string | undefined {
  const attribute = node.attributes.properties.find(
    (property): property is ts.JsxAttribute =>
      ts.isJsxAttribute(property) && property.name.getText() === name
  );
  return attribute?.initializer && ts.isStringLiteral(attribute.initializer)
    ? attribute.initializer.text
    : undefined;
}

function nativeDesktopControlViolations(): string[] {
  const violations: string[] = [];

  for (const file of sourceFiles(srcRoot)) {
    const relativePath = relative(repoRoot, file);
    if (
      NATIVE_CONTROL_CARVE_OUTS.some(
        (allowed) =>
          relativePath === allowed || relativePath.startsWith(allowed)
      )
    ) {
      continue;
    }

    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
    const visit = (node: ts.Node) => {
      if (
        ts.isJsxOpeningElement(node) ||
        ts.isJsxSelfClosingElement(node)
      ) {
        const tag = node.tagName.getText();
        if (["input", "select", "textarea"].includes(tag)) {
          const inputType = tag === "input" ? staticAttribute(node, "type") : undefined;
          if (tag !== "input" || !["file", "hidden"].includes(inputType ?? "")) {
            const { line } = source.getLineAndCharacterOfPosition(node.getStart());
            violations.push(
              `${relativePath}:${line + 1}:${tag}${inputType ? `[type=${inputType}]` : ""}`
            );
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  return violations.sort();
}

function nativeDesktopButtonOverages(): string[] {
  const overages: string[] = [];

  for (const file of sourceFiles(srcRoot)) {
    const relativePath = relative(repoRoot, file);
    if (
      NATIVE_CONTROL_CARVE_OUTS.some(
        (allowed) =>
          relativePath === allowed || relativePath.startsWith(allowed)
      )
    ) {
      continue;
    }
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
    let count = 0;
    const visit = (node: ts.Node) => {
      if (
        (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
        node.tagName.getText() === "button"
      ) {
        count += 1;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    const allowed = NATIVE_BUTTON_MAX_BY_FILE[relativePath] ?? 0;
    if (count > allowed) overages.push(`${relativePath}:${count}>${allowed}`);
  }

  return overages.sort();
}

describe("Ant Design migration final ratchet", () => {
  it("has an exact-zero legacy importer baseline", () => {
    expect(baseline.legacyImportFiles).toBe(0);
    expect(legacyImporters()).toEqual([]);
  });

  it("removes the retired ui wrapper directory", () => {
    expect(existsSync(retiredUiRoot)).toBe(false);
    expect(existsSync(retiredNativeDesktopTable)).toBe(false);
  });

  it("removes the retired widget and migration dependencies", () => {
    const dependencies = {
      ...packageJson.dependencies,
      ...packageJson.devDependencies,
    } as Record<string, string>;

    expect(
      RETIRED_PACKAGES.filter((packageName) => packageName in dependencies)
    ).toEqual([]);
  });

  it("keeps Ant's date engine behind the date-picker adapter", () => {
    expect(matchingSourceFiles(/from\s+["']dayjs["']/)).toEqual([
      datePickerAdapter,
    ]);
    expect(packageJson.dependencies.dayjs).toBeTruthy();
  });

  it("keeps forbidden Ant APIs and v7-deprecated size names out of source", () => {
    expect(
      matchingSourceFiles(
        /import\s*\{[^}]*\bForm\b[^}]*\}\s*from\s*["']antd["']/
      )
    ).toEqual([]);
    expect(
      matchingSourceFiles(/\bsize\s*(?:=|:)\s*["']middle["']/)
    ).toEqual([]);
  });

  it("declares direct Ant runtime dependencies explicitly", () => {
    expect(packageJson.dependencies.antd).toBeTruthy();
    expect(packageJson.dependencies["@ant-design/cssinjs"]).toBeTruthy();
    expect(packageJson.dependencies["@ant-design/fast-color"]).toBeTruthy();
    expect(packageJson.dependencies["@ant-design/nextjs-registry"]).toBeTruthy();
  });

  it("keeps ordinary desktop form controls on the Ant substrate", () => {
    expect(nativeDesktopControlViolations()).toEqual([]);
  });

  it("prevents new native desktop action-button widgets", () => {
    expect(nativeDesktopButtonOverages()).toEqual([]);
  });
});
