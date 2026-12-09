import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Button as AntButton } from "antd";
import { HAULSPAN_ANT_COMPONENT_DEFAULTS } from "@/theme/component-defaults";
import { darkConfig, lightConfig } from "@/theme/tokens";
import { KitButton } from "./button";

/**
 * BD-20 API contract. Written as SSR markup assertions (createElement, no JSX)
 * because the unit suite runs `environment: "node"` with an `src/**\/*.test.ts`
 * include glob — no jsdom, no .tsx test files.
 *
 * The `type` prop is the reason this file exists: antd spends its own `type`
 * prop on the variant channel and puts the DOM attribute on `htmlType`, so an
 * adapter that simply omits antd's `type` (as the mapping law requires) drops
 * every house call site's plain `type="submit"` on the floor — silently
 * turning submit buttons into default-type buttons inside a <form>, which
 * submits on click anyway in most browsers and therefore would NOT have
 * surfaced as an obvious visual break.
 */
describe("KitButton DOM contract", () => {
  it("forwards `type` to the rendered button's type attribute", () => {
    const html = renderToStaticMarkup(createElement(KitButton, { type: "submit" }, "Save"));
    expect(html).toContain('type="submit"');
  });

  it("lets an explicit `htmlType` win over `type`", () => {
    const html = renderToStaticMarkup(
      createElement(KitButton, { type: "button", htmlType: "submit" }, "Save")
    );
    expect(html).toContain('type="submit"');
    expect(html).not.toContain('type="button"');
  });

  it("defaults to antd's own button type when neither is given", () => {
    const html = renderToStaticMarkup(createElement(KitButton, null, "Save"));
    expect(html).toContain('type="button"');
  });

  it("keeps the BD-20 variant mapping off the DOM type attribute", () => {
    const html = renderToStaticMarkup(
      createElement(KitButton, { variant: "destructive", type: "submit" }, "Delete")
    );
    expect(html).toContain('type="submit"');
    expect(html).toContain("ant-btn");
  });

  it("renders the legacy outline name as a tonal filled control", () => {
    const html = renderToStaticMarkup(
      createElement(KitButton, { variant: "outline" }, "Cancel")
    );

    expect(html).toContain('data-ui-variant="outline"');
    expect(html).toContain("ant-btn-variant-filled");
    expect(html).not.toContain("ant-btn-variant-outlined");
  });

  it("makes bare Ant-owned actions tonal instead of white and outlined", () => {
    const html = renderToStaticMarkup(
      createElement(AntButton, HAULSPAN_ANT_COMPONENT_DEFAULTS.button, "Cancel")
    );
    const providers = readFileSync(
      resolve(process.cwd(), "src/app/providers.tsx"),
      "utf8"
    );

    expect(html).toContain("ant-btn-variant-filled");
    expect(html).not.toContain("ant-btn-variant-outlined");
    expect(providers).toContain(
      "button={HAULSPAN_ANT_COMPONENT_DEFAULTS.button}"
    );
  });

  it("keeps every neutral and disabled Button border token transparent", () => {
    for (const config of [lightConfig, darkConfig]) {
      expect(config.components?.Button).toMatchObject({
        defaultBorderColor: "transparent",
        defaultHoverBorderColor: "transparent",
        defaultActiveBorderColor: "transparent",
        borderColorDisabled: "transparent",
      });
    }
  });

  it("lets consumer Tailwind sizing replace the adapter default", () => {
    const html = renderToStaticMarkup(
      createElement(KitButton, { size: "sm", className: "h-8" }, "Save")
    );
    expect(html).toContain("h-8");
    expect(html).not.toMatch(/class="[^"]*\bh-7\b/);
  });

  it("keeps the loading label in the accessibility tree", () => {
    const html = renderToStaticMarkup(
      createElement(KitButton, { isLoading: true }, "Save changes")
    );
    expect(html).toContain("Save changes");
    expect(html).not.toContain("visibility:hidden");
    expect(html).toContain("opacity:0");
  });
});
