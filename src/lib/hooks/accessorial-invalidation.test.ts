import { describe, expect, it, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import { loadsKey } from "@/lib/hooks/load-keys";
import { customerCreditKeyRoot } from "@/lib/hooks/credit-limit-keys";
import { invoiceDeliveriesKey } from "@/lib/hooks/use-invoice-resend";
import {
  customerArKey,
  paymentHistoryKey,
} from "@/lib/hooks/use-payments";
import {
  pnlKeyRoot,
  revenueAnalyticsKey,
  tripAnalyticsKeyRoot,
} from "@/lib/hooks/operational-analytics-keys";
import {
  accessorialsKey,
  invalidateAccessorialViews,
} from "@/lib/hooks/use-accessorials";

describe("invalidateAccessorialViews", () => {
  it("invalidates the ledger, invoice/load detail, AR, payment, delivery, and analytics consumers", async () => {
    const invalidateQueries = vi.fn(async (input: unknown) => {
      void input;
    });
    const client = { invalidateQueries } as unknown as QueryClient;

    await invalidateAccessorialViews(client, "load-1", "fin-1");

    const keys = invalidateQueries.mock.calls.map((call) =>
      (call[0] as { queryKey: readonly unknown[] }).queryKey
    );
    expect(keys).toContainEqual(accessorialsKey("load-1"));
    expect(keys).toContainEqual(loadsKey);
    expect(keys).toContainEqual(customerArKey);
    expect(keys).toContainEqual(customerCreditKeyRoot);
    expect(keys).toContainEqual(invoiceDeliveriesKey);
    expect(keys).toContainEqual(paymentHistoryKey("fin-1"));
    expect(keys).toContainEqual(revenueAnalyticsKey);
    expect(keys).toContainEqual(pnlKeyRoot);
    expect(keys).toContainEqual(tripAnalyticsKeyRoot);
  });
});
