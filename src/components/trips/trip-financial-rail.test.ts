import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { blockedDriverPayView } from "@/lib/trips/compensation-view";
import { TripDriverPayPanel, TripMoneyHeadline } from "./trip-driver-pay-panel";

/**
 * The Financial tab stacks left-ruled blocks (money headline, Notice, manual
 * pay entry). They must share ONE text inset or the rail reads ragged: the
 * headline used to be `px-5` above `px-4` neighbours, and it was a byte-copy
 * living in two files, so fixing one left the other wrong. The headline is now
 * a single shared component; these tests pin the inset from the rendered
 * markup rather than from the source text.
 */

/** Every `border-l-4` block's class attribute in a rendered tree. */
function ruledBlockClasses(html: string): string[] {
  return [...html.matchAll(/class="([^"]*\bborder-l-4\b[^"]*)"/g)].map((match) => match[1]);
}

function panelWithNoticeAndManualEntry(): string {
  return renderToStaticMarkup(
    React.createElement(TripDriverPayPanel, {
      view: blockedDriverPayView({
        status: 422,
        code: "trip_compensation_policy_not_found",
        message: "No stored policy for this driver.",
      }),
      role: "admin",
      history: { confirmedAt: null, voidedAt: null, recordStands: false },
      pending: false,
      writeError: null,
      manual: {
        value: "1,250.50",
        error: null,
        pending: false,
        onChange: () => undefined,
        onPreview: () => undefined,
      },
      onConfirm: () => undefined,
      onVoidRequest: () => undefined,
    })
  );
}

describe("Trip Financial tab left rail", () => {
  it("insets the shared money headline at px-4, the same as its neighbours", () => {
    const html = renderToStaticMarkup(
      React.createElement(TripMoneyHeadline, {
        label: "Allocated gross",
        amount: "$4,800.00",
        note: "Gross is the sum of confirmed load allocations.",
      })
    );
    const blocks = ruledBlockClasses(html);

    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain("px-4");
    expect(blocks[0]).not.toContain("px-5");
  });

  it("gives every left-ruled block in the pay panel the same inset", () => {
    const blocks = ruledBlockClasses(panelWithNoticeAndManualEntry());

    // Blocked Notice + ManualPayEntry both render a ruled block.
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    for (const cls of blocks) {
      expect(cls).toContain("px-4");
      expect(cls).not.toContain("px-5");
    }
  });

  it("keeps the on-screen pay panel off the raw sub-token type sizes", () => {
    const html = panelWithNoticeAndManualEntry();

    expect(html).not.toContain("text-[10px]");
    expect(html).not.toContain("text-[9px]");
  });
});
