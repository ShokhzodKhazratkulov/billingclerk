import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateAntdDarkCss } from "./generate-antd-dark-css";

const outputPath = resolve(process.cwd(), "src/app/antd-dark.css");

/**
 * Same committed-generated-CSS + drift-test pattern as
 * src/lib/tma/token-output.test.ts, with one addition: this is ALSO the
 * generator's entry point.
 *
 * A tsx CLI (matching scripts/generate-tma-tokens.ts's shape) binds a
 * local IPC pipe on startup and is blocked by this environment's command
 * sandbox (measured: "EPERM: operation not permitted, listen" on the tsx
 * loader's pipe file) — re-running it with the sandbox disabled works but
 * is not a command this workflow may repeat routinely. Vitest already transpiles
 * this file's TS in-process via esbuild with no port binding (the
 * ordinary `npm test` run already proves that), so:
 *
 *   npm run generate:antd-dark
 *     = ANTD_DARK_WRITE=1 vitest run src/theme/antd-dark-output.test.ts
 *
 * writes src/app/antd-dark.css via the SAME `generateAntdDarkCss()` used
 * by the strict-compare assertion below, then that assertion (run again,
 * without the env var) is the idempotency check — `npm run
 * generate:antd-dark` twice does a write-then-compare-clean, and a plain
 * `npm test` run always does a pure compare (never mutates the committed
 * file unless ANTD_DARK_WRITE=1 is set).
 */
describe("generated antd dark-theme CSS", () => {
  it("matches the committed output exactly", async () => {
    const generated = generateAntdDarkCss();

    if (process.env.ANTD_DARK_WRITE === "1") {
      await writeFile(outputPath, generated, "utf8");
    }

    const committed = await readFile(outputPath, "utf8");
    expect(committed).toBe(generated);
  });

  it("is deliberately unlayered (never wrapped in @layer antd)", () => {
    const css = generateAntdDarkCss();
    expect(css).not.toContain("@layer");
  });

  it("scopes every rule under next-themes' .dark class, never :root", () => {
    const css = generateAntdDarkCss();
    expect(css).not.toContain(":root");
    expect(css).toContain(".dark .bc, .dark.bc {");
  });

  it("carries the hand-maintained footer (plan §4 amendment 6)", () => {
    const css = generateAntdDarkCss();
    expect(css).toContain(".dark .ant-picker-dropdown .ant-picker-cell-week {");
    expect(css).toContain(".dark .ant-picker-dropdown .ant-picker-time-panel-column-active {");
    expect(css).toContain(".dark .ant-image-preview-close {");
  });

  it("ships parser-safe Tag and elevated-surface variables in the dark sheet", () => {
    const css = generateAntdDarkCss();

    expect(css).not.toContain("oklch(");
    expect(css).not.toContain("--ant-tag-default-bg: #000000");
    expect(css).toContain("--ant-color-bg-container: #12161D;");
    expect(css).toContain("--ant-color-bg-elevated: #12161D;");
    expect(css).toContain("--ant-color-success-bg: #112B21;");
    expect(css).toContain("--ant-color-warning-bg: #34230E;");
    // info was neutralized to the carbonControl quiet-fill step (2026-08-17
    // color-contract phase 1) — no longer a blue-tinted container.
    expect(css).toContain("--ant-color-info-bg: #232A34;");
    expect(css).toContain("--ant-color-error-bg: #37171B;");
    expect(css).toContain(".dark .bc.ant-tag {");
    expect(css).toContain("--ant-tag-default-bg: #1e2228;");
    expect(css).toContain("--ant-tag-default-color: #F2F4F6;");
  });

  it("ships the Command geometry and board-mode Segmented contract in dark mode", () => {
    const css = generateAntdDarkCss();

    expect(css).toContain("--ant-color-text-placeholder: #A9B1BB;");
    expect(css).toContain(".dark .bc.ant-segmented {");
    expect(css).toContain("--ant-segmented-track-bg: #0A0C10;");
    expect(css).toContain("--ant-segmented-item-selected-bg: #12161D;");
    expect(css).toContain("--ant-table-row-selected-hover-bg: #1B2440;");
    // Both re-pointed to the actionBlue soft container (2026-08-17
    // color-contract phase 1) — selection/primary-bg is an action
    // affordance, not the (now-neutral) info container.
    expect(css).toContain("--ant-color-primary-bg: #1B2440;");
    expect(css).toContain("--ant-control-item-bg-active-hover: #1B2440;");
    expect(css).toContain("--ant-select-option-selected-bg: #1B2440;");
    expect(css).toContain("--ant-date-picker-cell-hover-with-range-bg: #1B2440;");
    // Progress's default stroke is antd's own colorInfo derivation (no
    // explicit override exists) — it flows through the info neutralization
    // (2026-08-17 color-contract phase 1) from a blue tint to the neutral
    // ink-muted tone, same as every other colorInfo consumer.
    expect(css).toContain(".dark .bc.ant-progress {");
    expect(css).toContain("--ant-progress-default-color: #a9b1bb;");
    expect(css).not.toMatch(
      /--ant-(?:color-primary-bg|control-item-bg-active-hover|select-option-selected-bg|date-picker-cell-hover-with-range-bg):\s*#f/i
    );
  });
});
