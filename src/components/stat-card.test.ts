import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { StatCard } from "./stat-card";

describe("StatCard visual hierarchy", () => {
  it("shows the financial basis even when a metric has no drill-down", () => {
    const html = renderToStaticMarkup(createElement(StatCard, {
      label: "Annual premium",
      value: "$12,000.00",
      hint: "active policies with a premium entered",
    }));
    expect(html).toContain("active policies with a premium entered</p>");
    expect(html).not.toContain("sr-only");
  });

  it("keeps semantic labels and complete monetary values in compact summaries", () => {
    const html = renderToStaticMarkup(
      createElement(StatCard, {
        label: "Net margin",
        value: "$42,500",
        accent: "success",
      })
    );

    expect(html).toContain("text-success");
    expect(html).toContain("text-xs font-medium");
    expect(html).toContain("money-display block break-words text-xl");
    expect(html).not.toContain("height:32px");
    expect(html).not.toContain("text-muted-foreground/50");
  });

  it("keeps drill-down affordances visible at rest", () => {
    const html = renderToStaticMarkup(
      createElement(StatCard, {
        label: "Loads in transit",
        value: "18",
        onClick: () => undefined,
        hint: "View loads",
      })
    );

    expect(html).toContain("text-primary");
    expect(html).toContain("View loads");
    expect(html).not.toContain("opacity-0");
  });
});
