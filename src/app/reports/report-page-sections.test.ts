import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReportResults } from "./report-page-sections";

/**
 * The org-wide custom report is the OTHER consumer of the run endpoint's
 * degraded-money notices. Without them it renders blank money cells with no
 * explanation while the email route refuses the same payload — three surfaces,
 * three stories. The rows view must show the reason next to the blanks.
 */
const META = { truncated: false, cap: 5000, notices: [] as string[] };

function render(notices: string[]) {
  return renderToStaticMarkup(
    React.createElement(ReportResults, {
      mode: "rows" as const,
      groups: null,
      rows: [],
      meta: { ...META, notices },
      columns: [],
      summaryColumns: [],
    })
  );
}

describe("ReportResults money notices", () => {
  it("renders every degraded-money reason with the rows", () => {
    const html = render([
      "Report Trip trip-1 compensation does not reconcile",
      "Report Load load-9 has invalid COD evidence money",
    ]);
    expect(html).toContain("failed validation and is shown as unknown");
    expect(html).toContain("Report Trip trip-1 compensation does not reconcile");
    expect(html).toContain("Report Load load-9 has invalid COD evidence money");
  });

  it("renders nothing extra when the run carried no notices", () => {
    expect(render([])).not.toContain("failed validation");
  });
});
