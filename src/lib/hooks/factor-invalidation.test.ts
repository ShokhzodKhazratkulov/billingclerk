import { describe, expect, it, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import { loadsKey } from "@/lib/hooks/load-keys";
import {
  invoiceDocumentKeyRoot,
  invoiceEmailPreviewKeyRoot,
} from "@/lib/hooks/invoice-document-keys";
import {
  factorsKeyRoot,
  invalidateFactorDocuments,
} from "@/lib/hooks/use-factors";
import { customerArKey } from "@/lib/hooks/use-payments";
import { invoiceDeliveriesKey } from "@/lib/hooks/use-invoice-resend";

describe("ACC-5 factor cache fanout", () => {
  it("invalidates AR, invoice preview/PDF, delivery, factor, and load consumers", async () => {
    const invalidateQueries = vi.fn(async (input: unknown) => {
      void input;
    });
    await invalidateFactorDocuments({ invalidateQueries } as unknown as QueryClient);
    const keys = invalidateQueries.mock.calls.map((call) =>
      (call[0] as { queryKey: readonly unknown[] }).queryKey
    );
    expect(keys).toContainEqual(factorsKeyRoot);
    expect(keys).toContainEqual(loadsKey);
    expect(keys).toContainEqual(customerArKey);
    expect(keys).toContainEqual(invoiceDocumentKeyRoot);
    expect(keys).toContainEqual(invoiceEmailPreviewKeyRoot);
    expect(keys).toContainEqual(invoiceDeliveriesKey);
  });
});
