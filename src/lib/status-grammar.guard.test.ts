import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * R4 (color contract) — the web status grammar, guarded at the CALL SITES.
 *
 * status-dot.test.ts proves the component renders a dot and never a fill, but
 * that assertion is closed over a literal record in the component's own file:
 * it can never redden for anything that happens outside it. Nothing stopped a
 * `<Badge variant={loadStatusVariant(...)}>` from creeping back into a table,
 * which is precisely how the filled-chip grammar survived the first phase.
 *
 * So this reads the consumers' source. It strips comments first — a guard that
 * matches its own explanation teaches the next author to delete the
 * explanation instead of keeping the property (DEFECT_LOG, the guard-must-
 * read-code rule).
 */

const ROOT = process.cwd();

/** Every file that renders a pipeline status from src/lib/status-colors.ts. */
const STATUS_CONSUMERS = [
  "src/components/dispatch-board-columns.tsx",
  "src/components/command-palette.tsx",
  "src/components/load-drawer.tsx",
  "src/components/settlement-history-columns.tsx",
  "src/components/payments-board-rows.tsx",
  "src/components/broker-loads-table.tsx",
] as const;

const VARIANT_FNS = "(?:loadStatusVariant|invoiceStatusVariant|settlementStatusVariant)";

/** Remove block and line comments so prose cannot satisfy or trip a match. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function readStripped(relPath: string): string {
  const abs = resolve(ROOT, relPath);
  expect(existsSync(abs), `${relPath} is missing — update STATUS_CONSUMERS`).toBe(true);
  return stripComments(readFileSync(abs, "utf8"));
}

describe("web status grammar (R4)", () => {
  it.each(STATUS_CONSUMERS)("%s renders pipeline status as a dot, not a filled chip", (relPath) => {
    const src = readStripped(relPath);

    // The status variant functions still exist and are still the one authority.
    expect(src).toMatch(new RegExp(VARIANT_FNS));

    // ...but a variant may never be handed to Badge or the retired StatusTag.
    // Matched across newlines because prettier wraps these call sites.
    const filledChip = new RegExp(`<(?:Badge|StatusTag)[^>]*variant=\\{[^}]*${VARIANT_FNS}`, "s");
    expect(src, `${relPath} still renders a status through a filled chip`).not.toMatch(filledChip);

    expect(src, `${relPath} should render status through StatusDot`).toMatch(/StatusDot/);
  });

  it("StatusTag is gone, not merely unused", () => {
    // It wrapped antd's Tag and re-opened the cascade-layer surface recorded as
    // D-2026-0813-11 for whoever adopted it next. Leaving a live export with no
    // importers is an invitation, not a deletion.
    expect(existsSync(resolve(ROOT, "src/components/kit/status-tag.tsx"))).toBe(false);
    // And nothing anywhere still reaches for it.
    for (const relPath of STATUS_CONSUMERS) {
      expect(readStripped(relPath)).not.toMatch(/from\s+["']@\/components\/kit\/status-tag["']/);
    }
  });

  it("the accent rail never uses an alpha composite", () => {
    // An alpha-composited token is not the token: 40% #5A6472 over the light
    // canvas measures 1.78:1, under the 3:1 non-text floor, and the ratio is
    // invisible to any test that only reads the class name (DEFECT_LOG C-23).
    // status-dot-contrast.test.ts measures the resolved values; this pins the
    // source so the two cannot disagree.
    const src = readStripped("src/lib/status-colors.ts");
    const accentBody = src.slice(src.indexOf("export function loadStatusAccentClass"));
    expect(accentBody).not.toMatch(/return\s+"bg-[a-z-]+\/\d+"/);
  });
});
