import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/**
 * Defect-class guardrails (docs/DEFECT_LOG.md Part 1). These are the AUTOMATED
 * half of the immune system: prose review-lenses are forgettable, so the classes
 * that CAN be machine-checked fail CI here instead of relying on someone
 * remembering to look. Each guard maps to a class that has bitten the project
 * 2+ times.
 *
 * Source-scanning (no DB), so it runs in the normal vitest gate on every PR.
 * A guard that flags a legitimate case is silenced by an explicit inline
 * allowlist comment (documented per guard) — the point is a CONSCIOUS decision,
 * not a silent bypass.
 */

const SRC = join(process.cwd(), "src");

/** Recursively collect .ts/.tsx files under a dir, skipping tests + node_modules. */
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      walk(p, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(p);
    }
  }
  return out;
}

const ALL_FILES = walk(SRC);
const rel = (p: string) => p.slice(process.cwd().length + 1);

/** Collect every TypeScript source under a test-bearing root. */
function walkTypeScriptSources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const entry = statSync(path);
    if (entry.isDirectory()) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      walkTypeScriptSources(path, out);
    } else if (/\.(ts|tsx|mts|cts)$/.test(name)) {
      out.push(path);
    }
  }
  return out;
}

const P6_CLEANUP_FILES = [
  ...walkTypeScriptSources(SRC),
  ...walkTypeScriptSources(join(process.cwd(), "tests")),
  ...walkTypeScriptSources(join(process.cwd(), "e2e")),
];

const P6_LOAD_DELETE_HELPER = "tests/helpers/p6-cleanup.ts";

function propertyName(expression: ts.Expression): string | null {
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  if (
    ts.isElementAccessExpression(expression) &&
    expression.argumentExpression &&
    (ts.isStringLiteral(expression.argumentExpression) ||
      ts.isNoSubstitutionTemplateLiteral(expression.argumentExpression))
  ) {
    return expression.argumentExpression.text;
  }
  return null;
}

function propertyTarget(expression: ts.Expression): ts.Expression | null {
  if (ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression)) {
    return expression.expression;
  }
  return null;
}

function unwrapExpression(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function isLoadDelegate(expression: ts.Expression, aliases: ReadonlySet<string>): boolean {
  const target = unwrapExpression(expression);
  if (ts.isIdentifier(target)) return aliases.has(target.text);
  return propertyName(target) === "load";
}

function loadDelegateAliases(sourceFile: ts.SourceFile): Set<string> {
  const aliases = new Set(["load"]);
  let changed = true;

  while (changed) {
    changed = false;
    function visit(node: ts.Node): void {
      if (ts.isVariableDeclaration(node) && node.initializer) {
        if (ts.isIdentifier(node.name) && isLoadDelegate(node.initializer, aliases)) {
          const size = aliases.size;
          aliases.add(node.name.text);
          changed ||= aliases.size !== size;
        } else if (ts.isObjectBindingPattern(node.name)) {
          for (const element of node.name.elements) {
            const sourceName = element.propertyName ?? element.name;
            if (
              ts.isIdentifier(element.name) &&
              (ts.isIdentifier(sourceName) || ts.isStringLiteral(sourceName)) &&
              sourceName.text === "load"
            ) {
              const size = aliases.size;
              aliases.add(element.name.text);
              changed ||= aliases.size !== size;
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(sourceFile);
  }

  return aliases;
}

function directLoadDeleteAccesses(label: string, source: string): string[] {
  if (!source.includes("deleteMany") || !/\bload\b/.test(source)) return [];
  const sourceFile = ts.createSourceFile(
    label,
    source,
    ts.ScriptTarget.Latest,
    true,
    label.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const aliases = loadDelegateAliases(sourceFile);
  const locations: string[] = [];

  function visit(node: ts.Node): void {
    if (ts.isExpression(node) && propertyName(node) === "deleteMany") {
      const target = propertyTarget(node);
      if (target && isLoadDelegate(target, aliases)) {
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
        locations.push(`${label}:${line}`);
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return [...new Set(locations)];
}

describe("defect-guard C-3 — portaled overlays respect the z-ladder", () => {
  // A portaled *Content / *Overlay (Radix Dialog/AlertDialog/Sheet/Popover
  // content) rendered at bare `z-50` stacks under any raised sibling (drawer
  // z-[100/101], date-picker z-[130]) it can be opened from — the delete-confirm
  // bug (#129). Modal/portaled content must carry an explicit z-[NNN] from the
  // ladder, never the default z-50. Allowlist a genuine base-layer overlay with
  // an inline `// z-ladder-ok:` comment on the same line.
  it("no portaled dialog/overlay Content uses bare z-50", () => {
    const offenders: string[] = [];
    for (const file of ALL_FILES) {
      // Only audit the overlay PRIMITIVES + any component that portals content.
      const text = readFileSync(file, "utf8");
      if (!/DialogPrimitive|Command\.Dialog/.test(text)) {
        continue;
      }
      const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      function visit(node: ts.Node): void {
        // Inspect string literals, not lines: dialog className declarations are
        // commonly multiline and cmdk uses lowercase overlayClassName/contentClassName.
        // The former line-based guard missed both real offenders.
        if (ts.isStringLiteralLike(node) && /\bz-50\b/.test(node.text)) {
          const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
          offenders.push(`${rel(file)}:${line}`);
        }
        ts.forEachChild(node, visit);
      }
      visit(sourceFile);
    }
    expect(
      offenders,
      `Portaled overlay content at bare z-50 stacks under raised siblings (defect class C-3, the ` +
        `delete-confirm-under-drawer bug). Use an explicit z-[NNN] from the ladder (drawer 100/101 · ` +
        `inline-picker 120 · date-picker 130 · dialog 140 · modal confirm 150). Offenders:\n` +
        offenders.join("\n")
    ).toEqual([]);
  });
});

describe("defect-guard C-23 — disabled text stays full-strength", () => {
  it("shared text-bearing controls never use disabled opacity", () => {
    const primitives = [
      "src/components/kit/button.tsx",
      "src/components/kit/input.tsx",
      "src/components/kit/select.tsx",
      "src/components/kit/textarea.tsx",
    ];
    const offenders = primitives.filter((file) => {
      const text = readFileSync(join(process.cwd(), file), "utf8");
      return /(?:disabled|data-disabled):opacity-/.test(text);
    });
    expect(
      offenders,
      `Disabled text opacity composites otherwise-safe tokens below contrast (C-23):\n${offenders.join("\n")}`
    ).toEqual([]);
  });
});

describe("defect-guard C-2 — every Dispatch view renders the payment-method contract", () => {
  it("table, Kanban, and Week all use the shared COD/Bill badge", () => {
    const views = [
      "src/components/dispatch-board-columns.tsx",
      "src/components/dispatch-board-kanban.tsx",
      "src/components/dispatch-week-card.tsx",
    ];
    const offenders = views.filter((file) => {
      const source = readFileSync(join(process.cwd(), file), "utf8");
      return !source.includes("<DispatchPaymentBadge");
    });
    expect(
      offenders,
      `A Dispatch presentation dropped the authoritative paymentMethod badge (C-2):\n${offenders.join("\n")}`
    ).toEqual([]);

    const tableView = readFileSync(
      join(process.cwd(), "src/components/dispatch-board.tsx"),
      "utf8"
    );
    expect(tableView).toContain(
      'import { createDispatchBoardColumns } from "@/components/dispatch-board-columns"'
    );
    expect(tableView).toContain("createDispatchBoardColumns({");
  });
});

describe("defect-guard C-1 — Prisma {not:}/{notIn:} on a nullable column drops NULL rows", () => {
  // Prisma emits SQL `<> X` for `{ not: X }`, which EXCLUDES NULL rows — the B5
  // cron-no-op + the audit's silent-exclusion class. Any `not:` / `notIn:` in a
  // query must be a CONSCIOUS decision: annotate the line (or the line above)
  // with `// prisma-not-ok:` confirming the column is NON-nullable or NULLs are
  // meant to be excluded. Unannotated uses fail so the author must think about it.
  it("every Prisma not:/notIn: filter is explicitly acknowledged", () => {
    const offenders: string[] = [];
    for (const file of ALL_FILES) {
      const text = readFileSync(file, "utf8");
      const lines = text.split("\n");
      lines.forEach((line, i) => {
        // Skip comment lines (a `// ... not: ...` explanation is not a query).
        const codePart = line.replace(/\/\/.*$/, "");
        if (/^\s*\*/.test(line) || /^\s*\/\//.test(line)) return;
        // Match a Prisma-style filter key `not:` or `notIn:` (object property).
        // Skip TypeScript `!` / comparison `!==` — only the object-key form.
        const isPrismaNot = /\b(not|notIn):\s*[\{"'\[A-Za-z]/.test(codePart);
        if (!isPrismaNot) return;
        const prev = i > 0 ? lines[i - 1] : "";
        const ackd = /prisma-not-ok:/.test(line) || /prisma-not-ok:/.test(prev);
        if (!ackd) offenders.push(`${rel(file)}:${i + 1}  ${line.trim().slice(0, 80)}`);
      });
    }
    expect(
      offenders,
      `A Prisma \`{ not: X }\` / \`{ notIn: [...] }\` on a NULLABLE column silently drops NULL ` +
        `rows (defect class C-1 — the B5 cron-no-op). Confirm the column is NON-nullable (or that ` +
        `excluding NULLs is intended) and add \`// prisma-not-ok:\` on that line or the line above. ` +
        `Unacknowledged uses:\n` + offenders.join("\n")
    ).toEqual([]);
  });

  it("all direct Load deletion is centralized in the reviewed P6 helper", () => {
    const accesses = P6_CLEANUP_FILES.flatMap((file) =>
      directLoadDeleteAccesses(rel(file), readFileSync(file, "utf8"))
    );
    const offenders = accesses.filter(
      (location) => !location.startsWith(`${P6_LOAD_DELETE_HELPER}:`)
    );
    const approved = accesses.filter((location) =>
      location.startsWith(`${P6_LOAD_DELETE_HELPER}:`)
    );

    expect(
      offenders,
      `P6 mirrors make ad-hoc Load deletion unsafe. Route every test cleanup through ` +
        `${P6_LOAD_DELETE_HELPER}; direct dot, bracket, and aliased delegate access is banned ` +
        `elsewhere (defect class C-1). Offenders:\n${offenders.join("\n")}`
    ).toEqual([]);
    expect(approved, "the reviewed helper must remain the one direct Load delete owner").toHaveLength(1);
  });

  it("detects dot, bracket, and common aliased Load delegates", () => {
    const fixtures = {
      dot: `prisma.load.deleteMany({});`,
      bracket: `prisma["load"]["deleteMany"]({});`,
      alias: `const loads = prisma.load; loads.deleteMany({});`,
      destructured: `const { load: tenantLoads } = prisma; tenantLoads.deleteMany({});`,
    };

    for (const [name, fixture] of Object.entries(fixtures)) {
      expect(directLoadDeleteAccesses(`${name}.test.ts`, fixture), name).toHaveLength(1);
    }
    expect(directLoadDeleteAccesses("safe.test.ts", `prisma.customer.deleteMany({});`)).toEqual([]);
  });
});

describe("defect-guard convention docs — C-2/C-4/C-5 review lenses are recorded", () => {
  // These classes can't be reliably AST-checked (they're semantic), so their
  // guard is a MANDATORY review lens documented in the defect log + standards.
  // This test just fails loudly if the defect log or the standards ritual loses
  // the lens — i.e. it guards the GUARD (so a future doc edit can't silently
  // drop the immune system).
  it("DEFECT_LOG.md still documents the 7 classes + preventions", () => {
    const log = readFileSync(join(process.cwd(), "docs", "DEFECT_LOG.md"), "utf8");
    for (const cls of ["C-1", "C-2", "C-3", "C-4", "C-5", "C-6", "C-7"]) {
      expect(log, `DEFECT_LOG.md must document class ${cls}`).toContain(cls);
    }
    expect(log).toMatch(/PREVENTION/);
  });

  it("ENGINEERING_STANDARDS.md ritual still requires lint + self-smoke + class check", () => {
    const std = readFileSync(join(process.cwd(), "docs", "ENGINEERING_STANDARDS.md"), "utf8");
    expect(std).toMatch(/npm run lint/);
    expect(std).toMatch(/DEFECT_LOG/);
    expect(std.toLowerCase()).toMatch(/user journey/);
  });
});
