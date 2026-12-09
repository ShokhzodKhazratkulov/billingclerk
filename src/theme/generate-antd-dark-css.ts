/**
 * Pure generator for `src/app/antd-dark.css` (antd migration plan §3,
 * amendment 3 — corrected after live measurement against installed antd
 * 6.5.3 found the original `theme.getDesignToken()`-diff design produces a
 * sheet with zero effect). No file I/O here — `./antd-dark-output.test.ts`
 * imports this both as the drift test AND as the generator's entry point
 * (`npm run generate:antd-dark` = `ANTD_DARK_WRITE=1 vitest run
 * src/theme/antd-dark-output.test.ts` — a tsx CLI would bind a local IPC
 * pipe that this environment's command sandbox blocks; vitest transpiles
 * this file's TS in-process via esbuild with no port binding, so it is the
 * sandbox-safe entry point). Same committed-generated-CSS + drift-test
 * SPLIT the repo already uses for the TMA token pipeline
 * (src/lib/tma/platform/token-css.ts -> scripts/generate-tma-tokens.ts /
 * src/lib/tma/token-output.test.ts) — this pipeline just has no separate
 * CLI script.
 *
 * ── Why NOT `theme.getDesignToken()` (measured) ─────────────────────────
 * `theme.getDesignToken(config)` only ever returns the ~535 flat
 * ALIAS/SEED tokens — passing a `components` block in has zero effect on
 * its output (measured: `'Drawer' in getDesignToken({ ..., components: {
 * Drawer: { zIndexPopup: 100 } } })` is `false`). A diff built from it can
 * never see a component-scoped override like Card's `boxShadow`.
 *
 * ── Why NOT a `:root`/`@layer antd` override sheet (measured) ───────────
 * antd's cssVar mode attaches variables to the `.bc` class ON EVERY
 * component root element (`cssVar.key` is a selector suffix, not a
 * `:root` scope) — SSR-rendering a <Button> under
 * `<ConfigProvider theme={{ cssVar: { key: 'bc' } }}>` produces
 * `<button class="ant-btn bc ant-btn-primary …">` and a
 * `.bc{--ant-color-primary:…}` rule, never `:root{…}`. And even with
 * `<StyleProvider layer>` (which DOES wrap antd's regular style rules in
 * `@layer antd{…}`), the `.bc{…}`/`.bc.ant-btn{…}` variable-declaration
 * blocks are emitted OUTSIDE that `@layer` block — i.e. UNLAYERED,
 * regardless of the `layer` prop (measured via
 * `extractStyle(cache, { plain: true })`). CSS cascade layers give
 * unlayered rules priority over ANY named layer regardless of source order
 * or specificity, so a `.dark { --ant-*: … }` sheet wrapped in
 * `@layer antd {}` can never win against antd's own unlayered `.bc{…}`
 * block — hence this file's output is plain, unlayered CSS.
 *
 * ── The actual method ─────────────────────────────────────────────────
 * SSR-render a coverage harness (COVERAGE_COMPONENTS below) once under
 * `lightConfig`, once under `darkConfig` (fresh cssinjs `createCache()`
 * per render), run `extractStyle(cache, { plain: true })` on each, parse
 * out every top-level `.bc`/`.bc.ant-<component>` variable-declaration
 * block (a small balanced-brace scanner — these blocks never nest and
 * never appear as multi-selector comma lists, measured), diff same-selector
 * blocks between the two runs, and emit only the vars that differ, with
 * the selector rewritten so it only matches under next-themes' `.dark`
 * class:
 *   `.bc`         -> `.dark .bc, .dark.bc`   (descendant AND compound —
 *                                              defensive, plan §4 amendment 1)
 *   `.bc.ant-X`   -> `.dark .bc.ant-X`
 */
import { renderToString } from "react-dom/server";
import { createCache, extractStyle, StyleProvider } from "@ant-design/cssinjs";
import {
  App,
  Button,
  Card,
  Checkbox,
  ConfigProvider,
  DatePicker,
  Drawer,
  Dropdown,
  Empty,
  Input,
  Layout,
  Menu,
  Modal,
  Popover,
  Progress,
  Radio,
  Segmented,
  Select,
  Skeleton,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  type ThemeConfig,
} from "antd";
import { createElement, type ReactElement } from "react";
import { darkConfig, darkManualOverrides, lightConfig } from "./tokens";

/**
 * Every Ant component the product and kit adapters touch
 * (plan §3's antd substrate list). Exported so a later burndown/coverage
 * gate can compare it against real app usage — see plan §6 gate 9 note on
 * "guards scanning the wrong runtime" (C-14): this list is the thing that
 * needs to stay in sync with adoption, not the other way around.
 */
export const COVERAGE_COMPONENTS = [
  "Button",
  "Input",
  "Select",
  "DatePicker",
  "Tag",
  "Table",
  "Card",
  "Drawer",
  "Modal",
  "App",
  "Menu",
  "Layout",
  "Tooltip",
  "Popover",
  "Progress",
  "Dropdown",
  "Checkbox",
  "Switch",
  "Radio",
  "Segmented",
  "Tabs",
  "Skeleton",
  "Empty",
] as const;

function renderCoverageHarness(): ReactElement {
  return createElement(
    App,
    null,
    createElement(
      "div",
      null,
      createElement(Button, { type: "primary" }, "Btn"),
      createElement(Input, { placeholder: "in" }),
      createElement(Select, { open: false, options: [{ value: "a", label: "a" }] }),
      createElement(DatePicker, {}),
      createElement(Tag, { color: "green" }, "ok"),
      createElement(Table, {
        dataSource: [],
        columns: [{ title: "x", dataIndex: "x" }],
        pagination: false,
      }),
      createElement(Card, {}, "card"),
      createElement(Drawer, { open: false }, "d"),
      createElement(Modal, { open: false }, "m"),
      createElement(Menu, { items: [{ key: "1", label: "one" }] }),
      createElement(
        Layout,
        {},
        createElement(Layout.Sider, {}),
        createElement(Layout.Content, {})
      ),
      createElement(Tooltip, { title: "t" }, createElement("span", null, "x")),
      createElement(Popover, { content: "c" }, createElement("span", null, "x")),
      createElement(Progress, { percent: 64, showInfo: false }),
      createElement(
        Dropdown,
        { menu: { items: [{ key: "1", label: "a" }] } },
        createElement("span", null, "x")
      ),
      createElement(Checkbox, {}, "c"),
      createElement(Switch, {}),
      createElement(Radio, {}, "r"),
      createElement(Segmented, {
        options: ["Board", "Week"],
        value: "Board",
      }),
      createElement(Tabs, { items: [{ key: "1", label: "a", children: "x" }] }),
      createElement(Skeleton, {}),
      createElement(Empty, {})
    )
  );
}

function extractPlainCss(theme: ThemeConfig): string {
  const cache = createCache();
  renderToString(
    createElement(
      StyleProvider,
      { cache },
      createElement(ConfigProvider, { theme }, renderCoverageHarness())
    )
  );
  return extractStyle(cache, { plain: true });
}

interface CssBlock {
  selector: string;
  vars: Map<string, string>;
}

/**
 * Balanced-brace top-level scanner: walks the css string tracking `{`/`}`
 * depth and records each depth-0 rule as {selector text before `{`, body
 * text between the matching braces}. Then keeps only rules whose selector
 * contains `.bc` and whose body is exclusively `--ant-*` custom-property
 * declarations (excludes antd's regular, non-variable style rules, e.g.
 * `.ant-btn{font-family:…}`, which also happen to mention unrelated
 * classes but never `.bc`).
 */
function parseBcVarBlocks(css: string): CssBlock[] {
  const blocks: CssBlock[] = [];
  let depth = 0;
  let selectorStart = 0;
  let bodyStart = -1;

  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === "{") {
      if (depth === 0) {
        bodyStart = i + 1;
      }
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && bodyStart >= 0) {
        const selector = css.slice(selectorStart, bodyStart - 1).trim();
        const body = css.slice(bodyStart, i);
        selectorStart = i + 1;
        bodyStart = -1;
        if (!selector.startsWith("@") && selector.includes(".bc")) {
          const vars = parseVarDeclarations(body);
          // Only keep genuine variable-declaration blocks (skip antd's
          // ordinary style rules that happen to share a `.bc` selector,
          // if any future antd version ever merges them).
          if (vars.size > 0 && [...vars.keys()].every((name) => name.startsWith("--"))) {
            blocks.push({ selector, vars });
          }
        }
      }
    }
  }
  return blocks;
}

function parseVarDeclarations(body: string): Map<string, string> {
  const vars = new Map<string, string>();
  for (const decl of body.split(";")) {
    const trimmed = decl.trim();
    if (!trimmed) continue;
    const colonIndex = trimmed.indexOf(":");
    if (colonIndex === -1) continue;
    const name = trimmed.slice(0, colonIndex).trim();
    const value = trimmed.slice(colonIndex + 1).trim();
    if (name.startsWith("--") && value) {
      vars.set(name, value);
    }
  }
  return vars;
}

function rewriteSelectorForDark(selector: string): string {
  if (selector === ".bc") {
    return ".dark .bc, .dark.bc";
  }
  return `.dark ${selector}`;
}

function diffBlocks(
  lightBlocks: CssBlock[],
  darkBlocks: CssBlock[]
): Map<string, Map<string, string>> {
  const lightBySelector = new Map(lightBlocks.map((b) => [b.selector, b.vars]));
  const diffs = new Map<string, Map<string, string>>();

  for (const darkBlock of darkBlocks) {
    const lightVars = lightBySelector.get(darkBlock.selector);
    const differing = new Map<string, string>();
    for (const [name, darkValue] of darkBlock.vars) {
      const lightValue = lightVars?.get(name);
      if (lightValue !== darkValue) {
        differing.set(name, darkValue);
      }
    }
    if (differing.size > 0) {
      diffs.set(darkBlock.selector, differing);
    }
  }
  return diffs;
}

function renderRule(selector: string, vars: Map<string, string>): string {
  const sortedNames = [...vars.keys()].sort();
  const declarations = sortedNames.map((name) => `  ${name}: ${vars.get(name)};`);
  return [`${rewriteSelectorForDark(selector)} {`, ...declarations, "}"].join("\n");
}

/**
 * HAND-MAINTAINED footer (plan §4 amendment 6): three antd internals that
 * bake a value at style-generation time from something no ThemeConfig
 * token controls (verified against installed antd 6.5.3 — none of these
 * selectors' properties appear in the diffed `.bc*` blocks above, because
 * antd never wires them to a token in the first place). Values sourced
 * from `darkManualOverrides` in src/theme/tokens.ts so the dark palette
 * still has one place of truth; this function just re-emits the same
 * three rules every run, which is what keeps `npm run generate:antd-dark`
 * idempotent.
 */
function renderManualFooter(): string {
  return [
    "/* ─── HAND-MAINTAINED (plan §4 amendment 6) ──────────────────────────",
    " * Values from src/theme/tokens.ts `darkManualOverrides` — not derived",
    " * from a diffable antd token, verified against installed antd 6.5.3.",
    " * The generator re-emits this section every run; edit the constants",
    " * in tokens.ts, not this file. ──────────────────────────────────── */",
    ".dark .ant-picker-dropdown .ant-picker-cell-week {",
    `  color: ${darkManualOverrides.pickerCellWeekColor};`,
    "}",
    ".dark .ant-picker-dropdown .ant-picker-time-panel-column-active {",
    `  background: ${darkManualOverrides.pickerTimeColumnActiveBg};`,
    "}",
    ".dark .ant-image-preview-close {",
    `  background: ${darkManualOverrides.imagePreviewCloseBg};`,
    "}",
  ].join("\n");
}

export function generateAntdDarkCss(): string {
  const lightBlocks = parseBcVarBlocks(extractPlainCss(lightConfig));
  const darkBlocks = parseBcVarBlocks(extractPlainCss(darkConfig));
  const diffs = diffBlocks(lightBlocks, darkBlocks);

  const sortedSelectors = [...diffs.keys()].sort();
  const rules = sortedSelectors.map((selector) => renderRule(selector, diffs.get(selector)!));

  const header = [
    "/* AUTO-GENERATED by src/theme/generate-antd-dark-css.ts — do not hand-edit.",
    " * Source: src/theme/tokens.ts (lightConfig / darkConfig), diffed via an",
    " * SSR-render + extractStyle pass (see that file for why a plain token",
    " * diff does not work).",
    " * Regenerate: npm run generate:antd-dark",
    " * Drift test: src/theme/antd-dark-output.test.ts",
    " *",
    " * lightConfig is the ONLY antd ThemeConfig ever mounted on",
    " * <ConfigProvider> (SSR-stable, plan §3). This sheet statically",
    " * overrides every --ant-* var (attached to antd's own `.bc` class on",
    " * each component, never a page-root selector) that differs under",
    " * next-themes' `.dark` class, so dark mode never runs a JS theme",
    " * switch — zero flash, zero hydration mismatch. DELIBERATELY left",
    " * OUTSIDE any cascade layer — antd's own `.bc{…}` variable blocks are",
    " * unlayered even under <StyleProvider layer>, and unlayered CSS always",
    " * beats layered CSS regardless of specificity or source order (plan §4",
    " * amendment 2).",
    " */",
  ].join("\n");

  return [header, ...rules, renderManualFooter(), ""].join("\n\n");
}
