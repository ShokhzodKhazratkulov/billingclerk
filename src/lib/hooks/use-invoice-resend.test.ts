import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invalidateQueries: vi.fn(), requestJson: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({
  useMutation: vi.fn((options: unknown) => options),
  useQuery: vi.fn((options: unknown) => options),
  useQueryClient: vi.fn(() => ({ invalidateQueries: mocks.invalidateQueries })),
}));
vi.mock("@/lib/hooks/request-json", () => ({ requestJson: (...args: unknown[]) => mocks.requestJson(...args) }));

import {
  invoiceDeliveriesKey,
  useInvoiceDeliveries,
  useResendInvoice,
} from "@/lib/hooks/use-invoice-resend";

beforeEach(() => vi.clearAllMocks());

describe("invoice resend hooks", () => {
  it("reads the shared delivery ledger index", async () => {
    const query = useInvoiceDeliveries() as unknown as {
      queryKey: readonly unknown[];
      queryFn: () => Promise<unknown>;
    };
    expect(query.queryKey).toEqual(invoiceDeliveriesKey);
    await query.queryFn();
    expect(mocks.requestJson).toHaveBeenCalledWith("/api/invoices/resend");
  });

  it("mints a request id per click and invalidates delivery metadata", async () => {
    const mutation = useResendInvoice() as unknown as {
      mutationFn: (loadId: string) => Promise<unknown>;
      onSuccess: (result: unknown, loadId: string) => void;
    };
    await mutation.mutationFn("load1");
    expect(mocks.requestJson).toHaveBeenCalledWith("/api/invoices/resend", expect.objectContaining({
      method: "POST",
      body: expect.stringMatching(/"loadId":"load1","requestId":"[^"]+"/),
    }));
    mutation.onSuccess({}, "load1");
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: invoiceDeliveriesKey });
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["audit", "load", "load1"] });
  });
});
