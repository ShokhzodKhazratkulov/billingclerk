import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

function parseTsx(relativePath: string): ts.SourceFile {
  const absolutePath = resolve(process.cwd(), relativePath);
  return ts.createSourceFile(
    absolutePath,
    readFileSync(absolutePath, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
}

function jsxTagName(node: ts.JsxOpeningLikeElement): string {
  return node.tagName.getText();
}

function findJsxTags(source: ts.SourceFile, tagName: string): ts.JsxOpeningLikeElement[] {
  const matches: ts.JsxOpeningLikeElement[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      jsxTagName(node) === tagName
    ) {
      matches.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return matches;
}

function hasJsxAncestor(node: ts.Node, tagName: string): boolean {
  let parent: ts.Node | undefined = node.parent;
  while (parent) {
    if (ts.isJsxElement(parent) && jsxTagName(parent.openingElement) === tagName) {
      return true;
    }
    parent = parent.parent;
  }
  return false;
}

function hasNamedImport(source: ts.SourceFile, moduleName: string, symbol: string): boolean {
  return source.statements.some((statement) => {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== moduleName
    ) {
      return false;
    }
    const bindings = statement.importClause?.namedBindings;
    return !!bindings && ts.isNamedImports(bindings) && bindings.elements.some((element) => element.name.text === symbol);
  });
}

function attributeExpression(node: ts.JsxOpeningLikeElement, name: string): string | undefined {
  const attribute = node.attributes.properties.find(
    (property): property is ts.JsxAttribute =>
      ts.isJsxAttribute(property) && property.name.getText() === name
  );
  return attribute?.initializer && ts.isJsxExpression(attribute.initializer)
    ? attribute.initializer.expression?.getText()
    : undefined;
}

const PAGE_FRAME_CLASS = "haulspan-page-frame";

/**
 * Every `.tsx` under `src/` that actually MOUNTS `<AppShell>` — discovered, not
 * listed. `AppShell`'s `Content` applies no padding by design, so the mounting
 * surface owns the page gutter; a guard that named its examples by hand is how
 * `/trips` shipped with none at all (its board carried a bare
 * `mx-auto max-w-[1720px]` while every sibling used `.haulspan-page-frame`).
 * Enumerating from the tree means a NEW AppShell surface is in scope the moment
 * it exists, without anyone remembering to add it here.
 */
function appShellMountFiles(): string[] {
  const root = resolve(process.cwd(), "src");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        if (entry !== "node_modules") walk(full);
      } else if (entry.endsWith(".tsx") && readFileSync(full, "utf8").includes("<AppShell")) {
        files.push(relative(process.cwd(), full).split("\\").join("/"));
      }
    }
  };
  walk(root);
  return files.sort();
}

/** `@/x` and `./x` → the file on disk, so a mount's page-level child can be read. */
function resolveComponentModule(importerRelPath: string, specifier: string): string | undefined {
  const base = specifier.startsWith("@/")
    ? resolve(process.cwd(), "src", specifier.slice(2))
    : specifier.startsWith(".")
      ? resolve(dirname(resolve(process.cwd(), importerRelPath)), specifier)
      : undefined;
  if (!base) return undefined;
  for (const candidate of [`${base}.tsx`, join(base, "index.tsx")]) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function importSpecifierFor(source: ts.SourceFile, symbol: string): string | undefined {
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const bindings = statement.importClause?.namedBindings;
    const named =
      !!bindings && ts.isNamedImports(bindings) && bindings.elements.some((el) => el.name.text === symbol);
    const defaulted = statement.importClause?.name?.text === symbol;
    if (named || defaulted) return statement.moduleSpecifier.text;
  }
  return undefined;
}

/**
 * The surfaces that legitimately do NOT land on the workspace frame, each with
 * the geometry it carries INSTEAD. This is a proof list, not a mute button: the
 * regex is asserted to still match, so an exempt surface cannot quietly decay
 * into the zero-gutter defect either, and an entry whose file is renamed or
 * un-mounted fails the test rather than rotting.
 */
const NON_WORKSPACE_APP_SHELL_SURFACES: Array<{ file: string; instead: RegExp; why: string }> = [
  {
    file: "src/app/invoices/[loadId]/page-content.tsx",
    instead: /mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 py-6/,
    why: "printable invoice document — a narrow paper column, not a workspace",
  },
  {
    file: "src/app/inspections/[inspectionId]/page-content.tsx",
    instead: /mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 py-6/,
    why: "printable inspection document",
  },
  {
    file: "src/app/settlements/[id]/statement/page-content.tsx",
    instead: /mx-auto max-w-3xl px-8 py-6/,
    why: "printable driver statement document",
  },
  {
    file: "src/app/fleet/work-orders/[id]/print/page-content.tsx",
    instead: /mx-auto max-w-3xl px-4 py-6 sm:px-6 lg:px-8/,
    why: "printable work-order sheet — the invoice/statement paper column (Wave D FLT-2)",
  },
];

describe("Ant Design runtime boundaries", () => {
  it("keeps RouteSkeleton client-side before accessing Skeleton.Input", () => {
    const source = parseTsx("src/components/kit/route-skeleton.tsx");
    const first = source.statements[0];

    expect(ts.isExpressionStatement(first)).toBe(true);
    expect(
      ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression)
        ? first.expression.text
        : undefined
    ).toBe("use client");
  });

  it("keeps every kit-shell command tooltip under the house TooltipProvider", () => {
    const source = parseTsx("src/components/kit/app-shell/index.tsx");
    const triggers = findJsxTags(source, "CommandPaletteTrigger");

    expect(hasNamedImport(source, "@/components/kit/tooltip", "TooltipProvider")).toBe(true);
    expect(triggers.length).toBeGreaterThan(0);
    expect(triggers.every((trigger) => hasJsxAncestor(trigger, "TooltipProvider"))).toBe(true);
  });

  it("keeps the only desktop rail toggle beside search inside the sticky Header", () => {
    const source = parseTsx("src/components/kit/app-shell/index.tsx");
    const toggles = findJsxTags(source, "KitButton").filter(
      (button) =>
        attributeExpression(button, "aria-label") ===
        'collapsed ? "Expand sidebar" : "Collapse sidebar"'
    );
    const header = findJsxTags(source, "Header")[0];
    let searchGroup: ts.JsxElement | undefined;
    let ancestor: ts.Node | undefined = toggles[0]?.parent;
    while (ancestor) {
      if (
        ts.isJsxElement(ancestor) &&
        jsxTagName(ancestor.openingElement) === "div" &&
        ancestor.getText().includes("<CommandPaletteTrigger")
      ) {
        searchGroup = ancestor;
        break;
      }
      ancestor = ancestor.parent;
    }

    expect(toggles).toHaveLength(1);
    expect(hasJsxAncestor(toggles[0], "Header")).toBe(true);
    expect(searchGroup?.openingElement.getText()).toContain("gap-3");
    expect(header.parent.getText()).toContain('className="sticky top-0 z-[60]"');
  });

  it("offsets every stacked sticky toolbar by the complete safe-area-aware shell height", () => {
    const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
    const dispatch = readFileSync(
      resolve(process.cwd(), "src/components/dispatch-board.tsx"),
      "utf8"
    );
    const billing = readFileSync(
      resolve(process.cwd(), "src/components/billing-view.tsx"),
      "utf8"
    );
    // R11 DELETED `src/app/agents/legacy-inbox.tsx`, which was this test's third
    // stacked-sticky example (its toolbar carried
    // `top-[calc(var(--shell-topbar-height)+0.5rem)]`). Its replacement, `/decisions`,
    // has NO page-level sticky top toolbar at all — its only sticky element is the
    // bottom-anchored bulk bar — so there is no successor offset to assert.
    //
    // Asserting the ABSENCE keeps this from silently becoming a two-example test:
    // the day someone gives the inbox a sticky top toolbar, this fails and forces
    // them to give it the shell-height offset the other two surfaces carry, rather
    // than a hardcoded pixel value that overlaps the shell on a notched device.
    const inbox = readFileSync(
      resolve(process.cwd(), "src/components/inbox/inbox-surface.tsx"),
      "utf8"
    );

    expect(css).toContain("env(safe-area-inset-top, 0px) + 1px");
    expect(dispatch).toContain("top-[var(--shell-topbar-height)]");
    expect(billing).toContain("top-[var(--shell-topbar-height)]");
    expect(inbox).not.toContain("sticky top-");
  });

  it("lands every AppShell page surface on the shared page-frame gutter", () => {
    const exempt = new Set(NON_WORKSPACE_APP_SHELL_SURFACES.map((entry) => entry.file));
    const mounts = appShellMountFiles();

    // Discovery itself must be working: both /trips routes mount the shell, and
    // they are the surfaces the zero-gutter defect actually shipped on.
    expect(mounts).toContain("src/app/trips/page.tsx");
    expect(mounts).toContain("src/app/trips/[id]/page.tsx");
    expect(mounts.length).toBeGreaterThan(10);

    const withoutFrame = mounts.filter((file) => {
      if (exempt.has(file)) return false;
      const source = parseTsx(file);
      return !findJsxTags(source, "AppShell")
        .filter(ts.isJsxOpeningElement)
        .some((opening) => {
          const element = opening.parent;
          if (!ts.isJsxElement(element)) return false;
          // Either the shell's own subtree carries the frame...
          if (element.getText().includes(PAGE_FRAME_CLASS)) return true;
          // ...or the page-level component it renders as a DIRECT child does
          // (the dispatch/billing/trips idiom: the route is a thin shell and the
          // board owns its frame). Only direct children count — a frame buried
          // in some grandchild is not this surface's gutter.
          return element.children.some((child) => {
            const tag = ts.isJsxElement(child)
              ? jsxTagName(child.openingElement)
              : ts.isJsxSelfClosingElement(child)
                ? jsxTagName(child)
                : undefined;
            if (!tag || !/^[A-Z]/.test(tag)) return false;
            const specifier = importSpecifierFor(source, tag.split(".")[0]);
            const modulePath = specifier ? resolveComponentModule(file, specifier) : undefined;
            return !!modulePath && readFileSync(modulePath, "utf8").includes(PAGE_FRAME_CLASS);
          });
        });
    });

    expect(withoutFrame).toEqual([]);
  });

  it("keeps every page-frame exemption documented and still true", () => {
    const mounts = new Set(appShellMountFiles());

    for (const entry of NON_WORKSPACE_APP_SHELL_SURFACES) {
      expect(mounts.has(entry.file), `${entry.file} no longer mounts AppShell`).toBe(true);
      expect(readFileSync(resolve(process.cwd(), entry.file), "utf8"), entry.why).toMatch(
        entry.instead
      );
    }
  });

  it("gives the mobile navigation Drawer an identity-based navigation label", () => {
    const source = parseTsx("src/components/kit/app-shell/index.tsx");
    const drawer = findJsxTags(source, "Drawer")[0];
    const label = findJsxTags(source, "span").find(
      (span) => attributeExpression(span, "id") === "mobileNavTitleId"
    );

    expect(attributeExpression(drawer, "aria-labelledby")).toBe("mobileNavTitleId");
    expect(label?.parent.getText()).toContain("HAULSPAN_IDENTITY.webProductName");
    expect(label?.parent.getText()).toContain("navigation");
  });

  it("keeps every persistent shell mark on the approved full-color asset", () => {
    const source = parseTsx("src/components/kit/app-shell/index.tsx");
    const marks = findJsxTags(source, "HaulspanMark");

    expect(marks).toHaveLength(2);
    expect(
      marks.every((mark) =>
        mark.attributes.properties.every(
          (property) =>
            !ts.isJsxAttribute(property) || property.name.getText() !== "inverse"
        )
      )
    ).toBe(true);
  });

  it("keeps the load Drawer named when its customer name is blank or it is closing", () => {
    const source = parseTsx("src/components/load-drawer.tsx");
    const drawer = findJsxTags(source, "Drawer")[0];
    const heading = findJsxTags(source, "h2").find(
      (h2) => attributeExpression(h2, "id") === "titleId"
    );

    expect(attributeExpression(drawer, "aria-label")).toBe("titleText");
    expect(attributeExpression(drawer, "aria-labelledby")).toBe("load ? titleId : undefined");
    expect(heading?.parent.getText()).toContain("{titleText}");
  });

  it("keeps facet checkboxes as the only interactive control in each filter row", () => {
    const source = parseTsx("src/components/kit/filter-bar.tsx");
    const checkboxes = findJsxTags(source, "AntdCheckbox");

    expect(checkboxes.length).toBeGreaterThan(0);
    expect(checkboxes.every((checkbox) => !hasJsxAncestor(checkbox, "button"))).toBe(true);
  });

  it("keeps column chooser checkboxes out of nested labels", () => {
    const source = parseTsx("src/components/kit/data-table/chooser.tsx");
    const checkboxes = findJsxTags(source, "Checkbox");

    expect(checkboxes.length).toBeGreaterThan(0);
    expect(checkboxes.every((checkbox) => !hasJsxAncestor(checkbox, "label"))).toBe(true);
  });

  it("renders customer expansion as content, never table rows nested in Ant cells", () => {
    const customers = parseTsx("src/components/customers-section.tsx");
    const core = readFileSync(
      resolve(process.cwd(), "src/components/kit/data-table/core.tsx"),
      "utf8"
    );

    expect(findJsxTags(customers, "TableRow")).toEqual([]);
    expect(findJsxTags(customers, "TableCell")).toEqual([]);
    expect(core).toContain("expandedRowKeys: subRows.map");
    expect(core).not.toContain("expandedRowKeys: pageRowIds");
  });

  it("requires stable DataTable row identities instead of Ant's deprecated index fallback", () => {
    const types = readFileSync(
      resolve(process.cwd(), "src/components/kit/data-table/types.ts"),
      "utf8"
    );
    const core = readFileSync(
      resolve(process.cwd(), "src/components/kit/data-table/core.tsx"),
      "utf8"
    );

    expect(types).toContain("getRowId: (row: T) => string;");
    expect(core).toContain("(row: T): string => getRowId(row)");
    expect(core).not.toContain("String(index");
  });

  it("keeps Ant's aria-hidden table measurement row out of the focus tree", () => {
    const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");

    expect(css).toMatch(
      /\[data-slot=["']table-container["']\]\s+\.ant-table-measure-row\s*\{[\s\S]*?visibility:\s*hidden;/
    );
  });

  it("makes Ant's internal DataTable scroll body a named keyboard region", () => {
    const core = readFileSync(
      resolve(process.cwd(), "src/components/kit/data-table/core.tsx"),
      "utf8"
    );
    const scrollRegion = readFileSync(
      resolve(process.cwd(), "src/components/kit/data-table/scroll-region.ts"),
      "utf8"
    );

    expect(core).toContain("useAccessibleTableScrollRegion(tableRef)");
    expect(core).toContain("ref={tableRef}");
    expect(scrollRegion).toContain('".ant-table-body, .ant-table-tbody-virtual-holder"');
    expect(scrollRegion).toContain('region.setAttribute("role", "region")');
    expect(scrollRegion).toContain('region.setAttribute("tabindex", "0")');
    expect(scrollRegion).toContain("DATA_TABLE_SCROLL_REGION_LABEL");
  });

  it("keeps mobile DataTable cards pointer-activatable with a real keyboard action", () => {
    const mobileCards = readFileSync(
      resolve(process.cwd(), "src/components/kit/data-table/mobile-cards.tsx"),
      "utf8"
    );

    expect(mobileCards).toContain('role="listitem"');
    expect(mobileCards).not.toContain("tabIndex={onRowClick ? 0 : undefined}");
    expect(mobileCards).not.toContain('event.key === "Enter" || event.key === " "');
    expect(mobileCards).toContain("isDataTableInteractiveTarget(event.target)");
    expect(mobileCards).toContain(
      "c.accessorKey !== undefined || c.accessorFn !== undefined"
    );
    expect(mobileCards).not.toContain("role=\"button\"");
  });

  it("keeps portalled Ant controls from activating their owning DataTable row", () => {
    const interaction = readFileSync(
      resolve(process.cwd(), "src/components/kit/data-table/interaction.ts"),
      "utf8"
    );
    const core = readFileSync(
      resolve(process.cwd(), "src/components/kit/data-table/core.tsx"),
      "utf8"
    );

    expect(interaction).toContain('".ant-picker-dropdown"');
    expect(interaction).toContain('".ant-select-dropdown"');
    expect(core).toContain("isDataTableInteractiveTarget(e.target)");
  });

  it("keeps actual page content inside every remaining tab contract", () => {
    for (const file of ["src/app/jobs/page-content.tsx", "src/app/settings/page-content.tsx"]) {
      const source = parseTsx(file);
      expect(findJsxTags(source, "Tabs").length).toBeGreaterThan(0);
      expect(findJsxTags(source, "TabsContent").length).toBeGreaterThan(0);
      expect(source.getText()).not.toContain('"aria-controls": undefined');
    }

    for (const file of [
      "src/components/billing-view.tsx",
      "src/components/dispatch-board.tsx",
    ]) {
      const source = parseTsx(file);
      expect(findJsxTags(source, "Tabs")).toEqual([]);
      expect(findJsxTags(source, "Segmented").length).toBeGreaterThan(0);
    }
  });
});
