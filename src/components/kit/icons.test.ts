import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ArrowRight,
  Circle,
  CircleNotch,
  Plus,
  RailCollapse,
  Rows,
} from "@/components/kit/icons";

describe("desktop TMS icon adapter", () => {
  it("uses the 20px Command baseline when no size is specified", () => {
    const html = renderToStaticMarkup(
      createElement(ArrowRight, { "aria-hidden": "true" })
    );

    expect(html).toContain('data-haulspan-icon="ArrowRight"');
    expect(html).toContain('width="20"');
    expect(html).toContain('height="20"');
    expect(html).toContain('stroke-width="2.1"');
    expect(html).toContain('viewBox="0 0 24 24"');
  });

  it("keeps neutral circle semantics and supports a filled state", () => {
    const outline = renderToStaticMarkup(createElement(Circle));
    const filled = renderToStaticMarkup(createElement(Circle, { weight: "fill" }));

    expect(outline).toContain("<circle");
    expect(outline).not.toContain('fill="currentColor"');
    expect(filled).toContain('fill="currentColor"');
  });

  it("preserves explicit size, mirrored, and spinner behavior", () => {
    const html = renderToStaticMarkup(
      createElement(CircleNotch, {
        size: 28,
        mirrored: true,
        "aria-hidden": "true",
      })
    );

    expect(html).toContain('width="28"');
    expect(html).toContain('height="28"');
    expect(html).toContain("transform:scaleX(-1)");
    expect(html).toContain("animate-spin");
  });

  it("uses a stronger stroke for bold operational glyphs", () => {
    const html = renderToStaticMarkup(createElement(ArrowRight, { weight: "bold" }));

    expect(html).toContain('stroke-width="2.4"');
  });

  it("provides a product-authored sidebar collapse glyph", () => {
    const html = renderToStaticMarkup(createElement(RailCollapse));

    expect(html).toContain('data-haulspan-icon="RailCollapse"');
    expect(html).toContain('d="M9 4V20"');
    expect(html).toContain('d="M16 9L13 12L16 15"');
  });

  it("uses a records grid—not furniture—for the table-view semantic", () => {
    const html = renderToStaticMarkup(createElement(Rows));

    expect(html).toContain('data-haulspan-icon="Rows"');
    expect(html).toContain('d="M9 3V21"');
    expect(html).toContain('d="M15 3V21"');
    expect(html).not.toContain("C20 10");
  });

  it("hides unlabelled vendor glyphs by default", () => {
    const html = renderToStaticMarkup(createElement(Plus));

    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('aria-label="plus"');
  });

  it("exposes an icon only when the caller supplies a semantic label", () => {
    const html = renderToStaticMarkup(
      createElement(Plus, { "aria-label": "Add load" })
    );

    expect(html).toContain('aria-label="Add load"');
    expect(html.match(/^<svg[^>]+>/)?.[0]).not.toContain('aria-hidden="true"');
    expect(html).toContain('role="img"');
  });

  it("does not duplicate a labelled button's accessible name", () => {
    const html = renderToStaticMarkup(
      createElement(
        "button",
        { "aria-label": "Add load" },
        createElement(Plus)
      )
    );

    expect(html.match(/aria-label="Add load"/g)).toHaveLength(1);
    expect(html).toContain('aria-hidden="true"');
  });
});
