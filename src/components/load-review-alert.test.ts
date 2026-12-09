import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/hooks/use-load-review", () => ({
  useConfirmLoadReview: () => ({ isPending: false, mutate: vi.fn() }),
}));

import { LoadReviewAlert, loadReviewConfirmation } from "@/components/load-review-alert";
import { ConfirmProvider } from "@/components/kit/confirm";

describe("load review confirmation echo-back", () => {
  it("renders the exact gross-rate cents through formatUSD and the VIN", () => {
    const copy = loadReviewConfirmation("1HGCM82633A004352", 125_050);
    expect(copy.displayedGross).toBe("$1,250.50");
    expect(copy.displayedVin).toBe("1HGCM82633A004352");
    expect(copy.body).toContain("Gross rate: $1,250.50");
    expect(copy.body).toContain("VIN: 1HGCM82633A004352");
    expect(copy.body).toContain("match the source document");
  });

  it("does not disguise missing values as a reviewed zero or blank VIN", () => {
    const copy = loadReviewConfirmation("  ", null);
    expect(copy.displayedGross).toBe("Not provided");
    expect(copy.displayedVin).toBe("Not provided");
  });

  it("shows both attested values beside the confirmation action", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        ConfirmProvider,
        null,
        React.createElement(LoadReviewAlert, {
          loadId: "load1",
          vin: "VIN-123",
          grossRateCents: 250_025,
        })
      )
    );
    expect(html).toContain("$2,500.25");
    expect(html).toContain("VIN-123");
    expect(html).toContain("Confirm gross rate &amp; VIN");
  });
});
