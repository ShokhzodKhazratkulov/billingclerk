import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GmailClassificationHealth } from "./gmail-classification-health";

function render(failedCount: number) {
  return renderToStaticMarkup(
    React.createElement(GmailClassificationHealth, { failedCount })
  );
}

describe("GmailClassificationHealth", () => {
  it("stays hidden when every classification is healthy", () => {
    expect(render(0)).toBe("");
  });

  it("shows a durable, actionable warning for failed classifications", () => {
    const singular = render(1);
    expect(singular).toContain('role="alert"');
    expect(singular).toContain("1 email needs AI labeling attention");
    expect(singular).toContain("Run Sync to retry");

    expect(render(3)).toContain("3 emails need AI labeling attention");
  });
});
