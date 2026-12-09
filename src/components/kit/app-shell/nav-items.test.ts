import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConfigProvider, Menu } from "antd";
import { describe, expect, it } from "vitest";
import { NAV } from "@/lib/nav";
import { lightConfig } from "@/theme/tokens";
import { buildNavMenuItems } from "./nav-items";

describe("AppShell navigation item geometry", () => {
  it("preserves Ant's icon wrapper class so the 24px glyph and 12px label gap apply", () => {
    const items = buildNavMenuItems({
      items: NAV.slice(0, 1),
      collapsed: false,
      badgeByHref: {},
      badgeTitles: {},
      activeKey: undefined,
    });
    const html = renderToStaticMarkup(
      createElement(
        ConfigProvider,
        { theme: lightConfig },
        createElement(Menu, { mode: "inline", items })
      )
    );

    expect(html).toMatch(/class="[^"]*ant-menu-item-icon[^"]*"/);
    expect(html).toContain('data-haulspan-icon="SquaresFour"');
  });
});
