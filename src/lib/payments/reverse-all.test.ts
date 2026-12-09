import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  postReversal: vi.fn(),
  authorizeCanonicalPaymentWriteTx: vi.fn(),
  bridgeLegacyCacheTx: vi.fn(),
  lockFinancialsTx: vi.fn(),
}));

vi.mock("@/lib/payments/post-payment", () => ({
  postReversal: (...args: unknown[]) => mocks.postReversal(...args),
}));
vi.mock("@/lib/payments/payment-post-support", () => ({
  authorizeCanonicalPaymentWriteTx: (...args: unknown[]) =>
    mocks.authorizeCanonicalPaymentWriteTx(...args),
  bridgeLegacyCacheTx: (...args: unknown[]) => mocks.bridgeLegacyCacheTx(...args),
  lockFinancialsTx: (...args: unknown[]) => mocks.lockFinancialsTx(...args),
}));

import { reverseAllActivePaymentsTx } from "./reverse-all";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.lockFinancialsTx.mockResolvedValue({ id: "fin-1", paidAmountCents: null });
  mocks.postReversal.mockImplementation(async (_tx, _orgId, input) => ({
    reversal: { id: `reversal:${input.reversesPaymentId}` },
  }));
});

describe("reverseAllActivePaymentsTx", () => {
  it("locks every shared batch in sorted order before reversing any payment", async () => {
    const events: string[] = [];
    const queryRaw = vi.fn<
      (query: unknown) => Promise<unknown[]>
    >(async (query) => {
      void query;
      events.push("batch-lock");
      return [];
    });
    mocks.postReversal.mockImplementation(async (_tx, _orgId, input) => {
      events.push(`reverse:${input.reversesPaymentId}`);
      return { reversal: { id: `reversal:${input.reversesPaymentId}` } };
    });
    const tx = {
      $queryRaw: queryRaw,
      invoicePayment: {
        findMany: vi.fn().mockResolvedValue([
          { id: "pay-a", method: "ach", remittanceBatchId: "batch-z" },
          { id: "pay-b", method: "ach", remittanceBatchId: "batch-a" },
          { id: "pay-c", method: "ach", remittanceBatchId: "batch-z" },
        ]),
      },
    };

    const result = await reverseAllActivePaymentsTx(tx as never, "org-1", {
      financialsId: "fin-1",
      reason: "Invoice reissue",
      postedByUserId: "user-1",
      postedByEmail: "owner@example.test",
    });

    expect(events).toEqual([
      "batch-lock",
      "reverse:pay-a",
      "reverse:pay-b",
      "reverse:pay-c",
    ]);
    const sql = queryRaw.mock.calls[0]?.[0] as { values?: unknown[] };
    expect(sql.values).toEqual(["org-1", "batch-a", "batch-z"]);
    expect(result.reversedCount).toBe(3);
  });

  it("skips the batch-lock query when no active posting has a batch", async () => {
    const tx = {
      $queryRaw: vi.fn(),
      invoicePayment: {
        findMany: vi.fn().mockResolvedValue([
          { id: "pay-a", method: "cash", remittanceBatchId: null },
        ]),
      },
    };
    await reverseAllActivePaymentsTx(tx as never, "org-1", {
      financialsId: "fin-1",
      reason: "Correction",
      postedByUserId: "user-1",
      postedByEmail: "owner@example.test",
    });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});
