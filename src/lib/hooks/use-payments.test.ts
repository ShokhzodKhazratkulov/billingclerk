import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const mocks = vi.hoisted(() => ({
  invalidateQueries: vi.fn(async (request: { queryKey: readonly unknown[] }) => {
    void request;
  }),
  requestJson: vi.fn(async (url: string, init?: RequestInit) => {
    void url;
    void init;
    return {};
  }),
  invalidateOperationalAnalytics: vi.fn(async (queryClient: unknown) => {
    void queryClient;
  }),
}));

vi.mock("@tanstack/react-query", () => ({
  useMutation: vi.fn((options: unknown) => options),
  useQuery: vi.fn((options: unknown) => options),
  useQueryClient: vi.fn(() => ({ invalidateQueries: mocks.invalidateQueries })),
}));
vi.mock("@/lib/hooks/request-json", () => ({
  requestJson: (...args: [string, RequestInit?]) => mocks.requestJson(...args),
}));
vi.mock("@/lib/hooks/operational-analytics-keys", () => ({
  invalidateOperationalAnalytics: (...args: [unknown]) => mocks.invalidateOperationalAnalytics(...args),
}));
vi.mock("@/lib/hooks/use-inbox-actions", () => ({ inboxKey: ["inbox"] as const }));

import { loadsKey } from "@/lib/hooks/load-keys";
import { customerCreditKeyRoot } from "@/lib/hooks/credit-limit-keys";
import {
  customerArKey,
  paymentHistoryKey,
  remittanceBatchesKeyRoot,
  useCreateRemittanceBatch,
  usePostPayment,
  useReversePayment,
} from "./use-payments";

type PostMutation = {
  mutationFn: (input: Record<string, unknown>) => Promise<unknown>;
  onSettled: (data: unknown, error: Error | null, input: Record<string, unknown>) => Promise<void>;
};

beforeEach(() => vi.clearAllMocks());

describe("use-payments cache coherence", () => {
  it("posts the exact structured payload and refreshes every dependent view", async () => {
    const mutation = usePostPayment() as unknown as PostMutation;
    const input = {
      financialsId: "fin1",
      amount: "9688.00",
      direction: "receipt",
      method: "ach",
      receivedDate: "2026-08-31",
      remittanceBatchId: "batch1",
    };
    await mutation.mutationFn(input);
    expect(mocks.requestJson).toHaveBeenCalledWith("/api/payments", expect.objectContaining({
      method: "POST",
      body: JSON.stringify(input),
    }));

    await mutation.onSettled(undefined, new Error("ambiguous response"), input);
    expect(mocks.invalidateOperationalAnalytics).toHaveBeenCalled();
    const keys = mocks.invalidateQueries.mock.calls.map(([request]) => request.queryKey);
    expect(keys).toEqual(expect.arrayContaining([
      loadsKey,
      customerArKey,
      customerCreditKeyRoot,
      ["inbox"],
      ["recon-evidence"],
      paymentHistoryKey("fin1"),
      remittanceBatchesKeyRoot,
    ]));
  });

  it("refreshes invoice history and every loaded batch even when a reversal response is lost", async () => {
    const mutation = useReversePayment() as unknown as PostMutation;
    const input = { financialsId: "fin1", paymentId: "pay1", reason: "Wrong invoice" };
    await mutation.mutationFn(input);
    expect(mocks.requestJson).toHaveBeenCalledWith("/api/payments/void", expect.objectContaining({
      method: "POST",
      body: JSON.stringify(input),
    }));
    await mutation.onSettled(undefined, new Error("timeout"), input);
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: paymentHistoryKey("fin1") });
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: remittanceBatchesKeyRoot });
  });

  it("sends the durable remittance-batch request identity unchanged", async () => {
    const mutation = useCreateRemittanceBatch() as unknown as PostMutation;
    const input = {
      requestId: "billing-batch:fixed-retry-key",
      payerLabel: "ACME",
      receivedDate: "2026-08-31",
      statedTotal: "100.00",
      method: "ach",
    };
    await mutation.mutationFn(input);
    expect(mocks.requestJson).toHaveBeenCalledWith(
      "/api/payments/batches",
      expect.objectContaining({ body: JSON.stringify(input) }),
    );
  });

  it("has no server import in the client hook", () => {
    const source = readFileSync(join(process.cwd(), "src/lib/hooks/use-payments.ts"), "utf8");
    expect(source).not.toMatch(/@\/lib\/(db|with-org|payments\/post-payment|payments\/payment-read)/);
    expect(source).not.toMatch(/from ["'](pg|node:)/);
  });
});
