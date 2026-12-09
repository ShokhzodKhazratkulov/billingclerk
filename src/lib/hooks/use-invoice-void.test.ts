import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Load } from "@/lib/hooks/use-loads";

const mocks = vi.hoisted(() => ({
  cancelQueries: vi.fn(),
  getQueryData: vi.fn(),
  setQueryData: vi.fn(),
  invalidateQueries: vi.fn(),
  requestJson: vi.fn(),
}));
vi.mock("@tanstack/react-query", () => ({
  useMutation: vi.fn((options: unknown) => options),
  useQuery: vi.fn((options: unknown) => options),
  useQueryClient: vi.fn(() => ({
    cancelQueries: mocks.cancelQueries,
    getQueryData: mocks.getQueryData,
    setQueryData: mocks.setQueryData,
    invalidateQueries: mocks.invalidateQueries,
  })),
}));
vi.mock("@/lib/hooks/request-json", () => ({ requestJson: (...args: unknown[]) => mocks.requestJson(...args) }));

import { loadsKey } from "@/lib/hooks/use-loads";
import { invoiceDeliveriesKey } from "@/lib/hooks/use-invoice-resend";
import { paymentsKeyRoot } from "@/lib/hooks/use-payments";
import { useInvoiceVoid } from "@/lib/hooks/use-invoice-void";

const row = {
  id: "load1",
  financials: {
    id: "fin1",
    grossRate: 100_00,
    driverPay: 70_00,
    netProfit: 30_00,
    invoiceStatus: "Sent",
    invoiceNumber: "INV-42",
    dueDate: null,
    paidDate: null,
    invoicedAt: "2026-07-01T00:00:00.000Z",
  },
} as Load;

type VoidMutation = {
  mutationFn: (input: { loadId: string; reason: string }) => Promise<unknown>;
  onMutate: (input: { loadId: string }) => Promise<{ before?: { financials: Load["financials"] } }>;
  onError: (error: Error, input: { loadId: string }, context: { before?: { financials: Load["financials"] } }) => void;
  onSettled: (result: unknown, error: Error | null, input: { loadId: string }) => Promise<void>;
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cancelQueries.mockResolvedValue(undefined);
  mocks.getQueryData.mockReturnValue([row]);
});

describe("useInvoiceVoid", () => {
  it("posts the required reason and applies a row-scoped optimistic revert", async () => {
    const mutation = useInvoiceVoid() as unknown as VoidMutation;
    await mutation.mutationFn({ loadId: "load1", reason: "Reissue correction" });
    expect(mocks.requestJson).toHaveBeenCalledWith("/api/invoices/void", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ loadId: "load1", reason: "Reissue correction" }),
    }));

    const context = await mutation.onMutate({ loadId: "load1" });
    expect(mocks.cancelQueries).toHaveBeenCalledWith({ queryKey: loadsKey });
    expect(context.before?.financials).toBe(row.financials);
    const optimistic = mocks.setQueryData.mock.calls[0]?.[1] as Load[];
    expect(optimistic[0]?.financials).toMatchObject({
      invoiceStatus: "Pending",
      invoiceNumber: null,
      invoicedAt: "2026-07-01T00:00:00.000Z",
    });
  });

  it("rolls back the exact financial row on error", () => {
    const mutation = useInvoiceVoid() as unknown as VoidMutation;
    mutation.onError(new Error("conflict"), { loadId: "load1" }, { before: { financials: row.financials } });
    const updater = mocks.setQueryData.mock.calls[0]?.[1] as (rows: Load[]) => Load[];
    const restored = updater([{ ...row, financials: { ...row.financials!, invoiceStatus: "Pending", invoiceNumber: null } }]);
    expect(restored[0]?.financials).toBe(row.financials);
  });

  it("awaits loads, payment views, delivery metadata, and history after an ambiguous error", async () => {
    const mutation = useInvoiceVoid() as unknown as VoidMutation;
    await mutation.onSettled(undefined, new Error("response lost"), { loadId: "load1" });
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["audit", "load", "load1"] });
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: invoiceDeliveriesKey });
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: loadsKey });
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: paymentsKeyRoot });
  });
});
