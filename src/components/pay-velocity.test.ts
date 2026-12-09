import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import { PayVelocity } from "@/components/pay-velocity";

describe("PayVelocity", () => {
  it("renders truthful timing language in a structured two-column row", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["customers", "ar"], [
      {
        id: "customer-1",
        name: "Nationwide Transport Services, LLC",
        paymentTerms: "N/A business days after N/A",
        avgDaysToPay: 75,
        onTimePct: 0,
      },
      {
        id: "customer-2",
        name: "Fast Auto",
        paymentTerms: "Net 15",
        avgDaysToPay: -4,
        onTimePct: 100,
      },
    ]);

    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(PayVelocity)
      )
    );

    expect(html).toContain("Payment Timing");
    expect(html).toContain("75 days late");
    expect(html).toContain("4 days early");
    expect(html).toContain("Terms unavailable");
    expect(html).toContain("Terms: Net 15");
    expect(html).toContain("grid-cols-[minmax(0,1fr)_auto]");
    expect(html).not.toContain("Avg days-to-pay vs terms");
    expect(html).not.toContain("N/A business days after N/A");
  });
});
