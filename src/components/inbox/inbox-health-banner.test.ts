import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PipelineHealth } from "@/lib/inbox/list-types";
import { InboxHealthBanner } from "./inbox-health-banner";

const unknownHealth: PipelineHealth = {
  status: "unknown",
  lastClosedAt: null,
  lagHours: null,
  maxLagHours: 24,
  asOf: "2026-09-07T20:00:00.000Z",
  closureVerifier: { mode: "report", lastRunAt: null },
};

function render(health: PipelineHealth): string {
  return renderToStaticMarkup(createElement(InboxHealthBanner, { health }));
}

describe("Inbox health disclosure", () => {
  it("keeps the unconfirmed consequence visible while explanatory background is collapsed", () => {
    const html = render(unknownHealth);
    const warning = html.slice(0, html.indexOf("<details"));
    const summary = html.match(/<summary[^>]*>([\s\S]*?)<\/summary>/)?.[1] ?? "";

    expect(warning).toContain('role="alert"');
    expect(warning).toContain("Decision checks unconfirmed · no completed check.");
    expect(warning).toContain("Counts and dollars may be stale.");
    expect(warning).not.toContain("Automatic closing");
    expect(summary).toContain("Automatic closing:");
    expect(summary).toContain("review-only");
    expect(summary).toContain("last checked never");
    expect(summary).toContain("Details");
    expect(html).not.toMatch(/<details[^>]*\sopen(?:[\s=>])/);
    expect(html).toContain("Treat an empty or small queue as unverified");
    expect(html).not.toContain("since never");
  });

  it("shows the last completed intake check separately from automatic closing's mode and timestamp", () => {
    const html = render({
      ...unknownHealth,
      status: "stale",
      lastClosedAt: "2026-09-05T18:00:00.000Z",
      lagHours: 50,
      closureVerifier: { mode: "enforce", lastRunAt: "2026-09-07T19:30:00.000Z" },
    });
    const warning = html.slice(0, html.indexOf("<details"));
    const summary = html.match(/<summary[^>]*>([\s\S]*?)<\/summary>/)?.[1] ?? "";

    expect(warning).toContain("Decision checks stale · last completed Sep 5, 2026");
    expect(warning).toContain("EDT");
    expect(summary).toContain("active");
    expect(summary).toContain("Sep 7, 2026");
    expect(html).toContain("50h old, past the 24h limit");
    expect(html).toContain("Automatic closing is a separate check");
  });

  it("keeps healthy automatic-closing information passive and visible", () => {
    const html = render({ ...unknownHealth, status: "ok", lastClosedAt: unknownHealth.asOf, lagHours: 0 });
    expect(html).toContain("Automatic closing:");
    expect(html).toContain("review-only");
    expect(html).toContain("last checked never");
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain("<details");
  });
});
