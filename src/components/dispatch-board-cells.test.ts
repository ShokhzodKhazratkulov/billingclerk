import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { dateCell } from "./dispatch-board-cells";

describe("Dispatch appointment context", () => {
  const now = Date.parse("2026-09-07T12:00:00Z");
  it("does not call a past inactive/completed appointment late", () => {
    const html = renderToStaticMarkup(dateCell("2026-09-01", "none", now));
    expect(html).toContain("Sep 1");
    expect(html).not.toContain("late");
  });
  it("retains the relative warning for an active exception", () => {
    expect(renderToStaticMarkup(dateCell("2026-09-01", "late", now))).toContain("6d late");
  });
});
