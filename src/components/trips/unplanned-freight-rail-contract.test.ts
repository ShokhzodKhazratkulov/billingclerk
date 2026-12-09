import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { UnplannedFreightItem } from "@/lib/trips/types";
import { UnplannedFreightRail } from "./unplanned-freight-rail";

function freight(
  id: string,
  eligible: boolean,
  code: UnplannedFreightItem["eligibility"]["code"]
): UnplannedFreightItem {
  return {
    id,
    loadNumber: `LOAD-${id}`,
    customerName: "Broker",
    origin: "Dallas, TX",
    destination: "Houston, TX",
    pickupDate: "2026-08-24T00:00:00.000Z",
    status: "Pending",
    vehicleCount: 1,
    grossCents: 72_500,
    billingHref: `/billing?load=${id}`,
    eligibility: {
      eligible,
      code,
      message: eligible
        ? "Ready to add to a Trip."
        : "This load already belongs to an active Trip.",
      moveRequired: false,
    },
  };
}

describe("UnplannedFreightRail planning queue", () => {
  it("renders ready freight as cards and keeps excluded loads collapsed", () => {
    const html = renderToStaticMarkup(React.createElement(UnplannedFreightRail, {
      items: [freight("ready", true, "eligible"), freight("owned", false, "already_in_trip")],
      eligibleCount: 1,
      isLoading: false,
      error: null,
      onRetry: vi.fn(),
    }));

    expect(html).toContain("1 ready");
    expect(html).toContain("LOAD-ready");
    expect(html).toContain("1 excluded from planning");
    expect(html).toContain("This load already belongs to an active Trip.");
    expect(html).toContain("Mon, Aug 24");
    expect(html).toContain("<details");
    expect(html).not.toContain("<details open");
    expect(html.match(/Open load/g)).toHaveLength(1);
  });
});
