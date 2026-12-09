import { FastColor } from "@ant-design/fast-color";
import { createCache, extractStyle, StyleProvider } from "@ant-design/cssinjs";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as Antd from "antd";
import type { ThemeConfig } from "antd";
import { HAULSPAN_BRAND_TOKENS } from "./generated/brand-tokens";
import { darkConfig, lightConfig } from "./tokens";

const STATUS_TAGS = [
  { color: "success", token: "success" },
  { color: "warning", token: "warning" },
  { color: "processing", token: "info" },
  { color: "error", token: "error" },
] as const;

function tokenColor(
  config: ThemeConfig,
  name:
    | "colorBgContainer"
    | "colorBorder"
    | "colorFillSecondary"
    | "colorFillTertiary"
): string {
  const value = config.token?.[name];
  expect(typeof value).toBe("string");
  return value as string;
}

function stringsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (value && typeof value === "object") {
    return Object.values(value).flatMap(stringsIn);
  }
  return [];
}

function relativeLuminance(color: string): number {
  const { r, g, b } = new FastColor(color).toRgb();
  const channels = [r, g, b].map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.04045
      ? normalized / 12.92
      : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return (
    0.2126 * channels[0]! +
    0.7152 * channels[1]! +
    0.0722 * channels[2]!
  );
}

function contrastRatio(foreground: string, background: string): number {
  const foregroundSolid = new FastColor(foreground)
    .onBackground(background)
    .toHexString();
  const lighter = Math.max(
    relativeLuminance(foregroundSolid),
    relativeLuminance(background)
  );
  const darker = Math.min(
    relativeLuminance(foregroundSolid),
    relativeLuminance(background)
  );
  return (lighter + 0.05) / (darker + 0.05);
}

function solidOn(color: string, background: string): string {
  return new FastColor(color).onBackground(background).toHexString();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function readCssVariable(css: string, variable: string): string {
  const match = css.match(
    new RegExp(`${escapeRegExp(variable)}:\\s*([^;}]+)[;}]`)
  );
  expect(match, `missing extracted CSS variable ${variable}`).not.toBeNull();
  return match![1]!.trim();
}

function renderInstalledTagFixture(config: ThemeConfig): {
  css: string;
  html: string;
} {
  const cache = createCache();
  const tags = ["default", ...STATUS_TAGS.map(({ color }) => color)].map(
    (color) => createElement(Antd.Tag, { color, key: color }, color)
  );
  const tree = createElement(
    StyleProvider,
    { cache },
    createElement(
      Antd.ConfigProvider,
      { theme: config },
      createElement(
        "div",
        null,
        ...tags,
        createElement(Antd.Input, { "aria-label": "Boundary probe" }),
        createElement(
          Antd.Drawer,
          { getContainer: false, open: false, title: "Status details" },
          createElement(Antd.Tag, { color: "success" }, "success")
        )
      )
    )
  );

  return {
    html: renderToString(tree),
    css: extractStyle(cache, { plain: true }),
  };
}

function readFilledStatusRule(css: string, status: string): string {
  const selector = `.ant-tag.ant-tag-${status}:not(.ant-tag-disabled).ant-tag-filled`;
  const match = css.match(
    new RegExp(`${escapeRegExp(selector)}\\{([^}]*)\\}`)
  );
  expect(match, `missing installed Ant Tag rule for ${status}`).not.toBeNull();
  return match![1]!;
}

describe("Ant Design color-parser compatibility", () => {
  it("keeps Ant and Tailwind semantic boundaries on the same Haulspan contract", () => {
    const globals = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
    expect(globals).toContain(
      "--primary: var(--haulspan-semantic-color-action-primary);"
    );
    expect(globals).toContain(
      "--background: var(--haulspan-semantic-color-surface-canvas);"
    );
    expect(globals).toContain(
      "--input: var(--haulspan-semantic-color-border-strong);"
    );
    expect(globals).toContain(
      "--sidebar-border: var(--haulspan-component-color-navigation-border);"
    );
    expect(globals).not.toMatch(/--primary:\s*oklch\(/);

    for (const [mode, config] of [
      ["light", lightConfig],
      ["dark", darkConfig],
    ] as const) {
      const brand = HAULSPAN_BRAND_TOKENS[mode];
      expect(config.token?.colorPrimary).toBe(brand.semantic.color.action.primary);
      expect(config.token?.colorBgLayout).toBe(brand.semantic.color.surface.canvas);
      expect(config.token?.colorBgContainer).toBe(brand.semantic.color.surface.raised);
      expect(config.token?.colorBorder).toBe(brand.semantic.color.border.strong);
      expect(
        contrastRatio(
          brand.component.color.navigation.border,
          brand.component.color.navigation.chassis
        ),
        `${mode} navigation boundary on the Midnight chassis`
      ).toBeGreaterThanOrEqual(3);

      const { css, html } = renderInstalledTagFixture(config);
      expect(html).toContain('aria-label="Boundary probe"');
      const boundary = readCssVariable(css, "--ant-color-border");
      const surface = readCssVariable(css, "--ant-color-bg-container");
      expect(
        contrastRatio(boundary, surface),
        `${mode} Ant control boundary ${boundary} on ${surface}`
      ).toBeGreaterThanOrEqual(3);
    }
  });

  it("does not pass unsupported OKLCH strings into either runtime theme", () => {
    for (const config of [lightConfig, darkConfig]) {
      expect(
        stringsIn(config).filter((value) => value.toLowerCase().includes("oklch("))
      ).toEqual([]);
    }
  });

  it("composites light Tag and solid-fill tokens to subtle neutrals, never black", () => {
    const background = tokenColor(lightConfig, "colorBgContainer");
    const tagDefault = new FastColor(
      tokenColor(lightConfig, "colorFillTertiary")
    )
      .onBackground(background)
      .toHexString();
    const solidSecondary = new FastColor(
      tokenColor(lightConfig, "colorFillSecondary")
    )
      .onBackground(background)
      .toHexString();

    expect(tagDefault).toBe("#f5f6f6");
    expect(solidSecondary).toBe("#f1f1f1");
  });

  it("preserves the intended dark Tag neutral instead of a parser fallback", () => {
    const tagDefault = new FastColor(
      tokenColor(darkConfig, "colorFillTertiary")
    )
      .onBackground(tokenColor(darkConfig, "colorBgContainer"))
      .toHexString();

    expect(tagDefault).toBe("#1e2228");
  });

  it("renders default and status Tags AA on container and Drawer surfaces", () => {
    for (const [themeName, config, expectedDefault] of [
      [
        "light",
        lightConfig,
        { background: "#f5f6f6", foreground: "#10151C" },
      ],
      [
        "dark",
        darkConfig,
        { background: "#1e2228", foreground: "#F2F4F6" },
      ],
    ] as const) {
      const { css, html } = renderInstalledTagFixture(config);
      const surfaces = [
        readCssVariable(css, "--ant-color-bg-container"),
        readCssVariable(css, "--ant-color-bg-elevated"),
      ];
      const defaultBackground = readCssVariable(css, "--ant-tag-default-bg");
      const defaultForeground = readCssVariable(css, "--ant-tag-default-color");

      expect(html).toContain("ant-tag-filled ant-tag-default bc");
      expect(css).toContain("background:var(--ant-color-bg-elevated)");
      expect(defaultBackground).toBe(expectedDefault.background);
      expect(defaultForeground).toBe(expectedDefault.foreground);
      expect(defaultBackground).not.toBe("#000000");

      for (const surface of surfaces) {
        expect(
          contrastRatio(defaultForeground, defaultBackground),
          `${themeName} default Tag on ${surface}`
        ).toBeGreaterThanOrEqual(4.5);
      }

      for (const { color, token } of STATUS_TAGS) {
        expect(html).toContain(`ant-tag-filled ant-tag-${color} bc`);
        const statusRule = readFilledStatusRule(css, color);
        expect(statusRule).toContain(
          `background-color:var(--ant-color-${token}-bg)`
        );
        expect(statusRule).toContain(`color:var(--ant-color-${token})`);

        const foreground = readCssVariable(css, `--ant-color-${token}`);
        const translucentBackground = readCssVariable(
          css,
          `--ant-color-${token}-bg`
        );

        for (const surface of surfaces) {
          const background = solidOn(translucentBackground, surface);
          expect(
            contrastRatio(foreground, background),
            `${themeName} ${color} Tag: ${foreground} on ${background} over ${surface}`
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});
