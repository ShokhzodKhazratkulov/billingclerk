import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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

function findJsxTags(
  source: ts.SourceFile,
  tagName: string
): ts.JsxOpeningLikeElement[] {
  const matches: ts.JsxOpeningLikeElement[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      node.tagName.getText() === tagName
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
    if (
      ts.isJsxElement(parent) &&
      parent.openingElement.tagName.getText() === tagName
    ) {
      return true;
    }
    parent = parent.parent;
  }
  return false;
}

function nearestJsxElementTag(node: ts.Node): string | undefined {
  let parent: ts.Node | undefined = node.parent;
  while (parent) {
    if (ts.isJsxElement(parent)) return parent.openingElement.tagName.getText();
    parent = parent.parent;
  }
  return undefined;
}

function attributeValue(
  node: ts.JsxOpeningLikeElement,
  name: string
): string | undefined {
  const attribute = node.attributes.properties.find(
    (property): property is ts.JsxAttribute =>
      ts.isJsxAttribute(property) && property.name.getText() === name
  );
  const initializer = attribute?.initializer;
  if (initializer && ts.isStringLiteral(initializer)) return initializer.text;
  if (initializer && ts.isJsxExpression(initializer)) {
    return initializer.expression?.getText();
  }
  return undefined;
}

describe("Ant Design consumer boundaries", () => {
  it("keeps the command palette input directly under the one search-chrome owner", () => {
    const inputs = findJsxTags(
      parseTsx("src/components/command-palette.tsx"),
      "Command.Input"
    );

    expect(inputs).toHaveLength(1);
    expect(nearestJsxElementTag(inputs[0])).toBe("Command");
  });

  it("keys command-palette recents by destination rather than duplicate labels", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/command-palette.tsx"),
      "utf8"
    );

    expect(source).toContain('value={`recent-${r.kind}-${r.href}`}');
    expect(source).not.toContain('value={`recent ${r.label}`}');
  });

  it("keeps Billing's only keyboard open action outside column visibility", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/billing-columns.tsx"),
      "utf8"
    );

    expect(source).toMatch(
      /id:\s*"carrier",[\s\S]{0,300}enableHiding:\s*false/
    );
  });

  it("keeps account theme radio labels visible and explicitly named", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/account-menu.tsx"),
      "utf8"
    );

    expect(source).toContain("aria-label={label}");
    expect(source).not.toContain("[&>span:first-child]:hidden");
  });

  it.each([
    ["src/components/email/email-mailbox-preferences.tsx", "Checkbox"],
    ["src/components/email/email-settings-dialog.tsx", "Checkbox"],
    ["src/components/dispatch-week-header.tsx", "AntdCheckbox"],
  ])("keeps %s checkboxes out of nested labels", (relativePath, tagName) => {
    const checkboxes = findJsxTags(parseTsx(relativePath), tagName);

    expect(checkboxes.length).toBeGreaterThan(0);
    expect(checkboxes.every((checkbox) => !hasJsxAncestor(checkbox, "label"))).toBe(
      true
    );
  });

  it.each([
    [
      "src/components/reports/qbo-expenses-card.tsx",
      "DateRangePicker",
      "Expense date range",
    ],
    ["src/components/settlement-create-workspace.tsx", "DatePicker", "Period start"],
    ["src/components/settlement-create-workspace.tsx", "DatePicker", "Period end"],
    ["src/components/dispatch-week-header.tsx", "KitDatePicker", "Jump to week"],
  ])(
    "keeps required date control %s:%s non-clearable",
    (relativePath, tagName, accessibleName) => {
      const matchingPickers = findJsxTags(parseTsx(relativePath), tagName).filter(
        (picker) => attributeValue(picker, "ariaLabel") === accessibleName
      );

      expect(matchingPickers).toHaveLength(1);
      expect(attributeValue(matchingPickers[0], "allowClear")).toBe("false");
    }
  );

  it("keeps settlement period fields visibly full-width and tied to their labels", () => {
    const source = parseTsx("src/components/settlement-create-workspace.tsx");
    const pickers = findJsxTags(source, "DatePicker").filter((picker) =>
      ["Period start", "Period end"].includes(attributeValue(picker, "ariaLabel") ?? "")
    );
    const labels = findJsxTags(source, "label");

    expect(pickers).toHaveLength(2);
    for (const picker of pickers) {
      const id = attributeValue(picker, "id");
      expect(id).toMatch(/^settlement-period-(?:start|end)$/);
      expect(attributeValue(picker, "className")).toContain("w-full");
      expect(attributeValue(picker, "aria-required")).toBe("true");
      expect(labels.some((label) => attributeValue(label, "htmlFor") === id)).toBe(true);
    }
  });

  it("keeps every Week column header pinned inside the bounded board scroller", () => {
    const board = readFileSync(
      resolve(process.cwd(), "src/components/dispatch-week-board.tsx"),
      "utf8"
    );
    const cells = readFileSync(
      resolve(process.cwd(), "src/components/dispatch-week-day-cell.tsx"),
      "utf8"
    );

    expect(board).toContain("max-h-[65svh]");
    expect(board).toContain("overflow-auto");
    expect(board).toContain("scroll-pt-12");
    expect(board).toContain("sticky left-0 top-0 z-40");
    expect(board).toContain("sticky top-0 z-30");
    expect(board).toContain("sticky left-0 z-30");
    expect(cells).toContain("sticky top-0 z-30");
  });
});
