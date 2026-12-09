import { describe, expect, it, vi } from "vitest";
import {
  createRemittanceBatchTx,
  recomputeRemittanceBatchTx,
} from "@/lib/payments/remittance-batch";

function balanceTx(input: {
  status?: string;
  voidedAt?: Date | null;
  statedTotalCents?: number;
  receiptCount?: number;
  receiptSum?: number;
}) {
  const batch = {
    id: "batch-1",
    status: input.status ?? "open",
    voidedAt: input.voidedAt ?? null,
    statedTotalCents: input.statedTotalCents ?? 100_00,
  };
  return {
    batch,
    tx: {
      $queryRaw: vi.fn().mockResolvedValue([{ id: batch.id }]),
      remittanceBatch: {
        findFirst: vi.fn().mockResolvedValue(batch),
        updateMany: vi.fn().mockImplementation(async ({ data }: { data: { status: string } }) => {
          batch.status = data.status;
          return { count: 1 };
        }),
      },
      invoicePayment: {
        aggregate: vi.fn().mockResolvedValue({
          _count: { id: input.receiptCount ?? 0 },
          _sum: { amountCents: input.receiptCount ? input.receiptSum ?? 0 : null },
        }),
      },
    },
  };
}

describe("recomputeRemittanceBatchTx", () => {
  it.each([
    [0, 0, "open"],
    [1, 100_00, "balanced"],
    [1, 90_00, "discrepant"],
    [1, 110_00, "discrepant"],
  ] as const)("derives %s receipt(s), %s cents as %s", async (receiptCount, receiptSum, status) => {
    const state = balanceTx({ receiptCount, receiptSum });
    const result = await recomputeRemittanceBatchTx(state.tx as never, "org-1", "batch-1");
    expect(result.status).toBe(status);
    expect(state.batch.status).toBe(status);
  });

  it("keeps voided terminal and refuses an aggregate beyond the Int cache", async () => {
    const terminal = balanceTx({ status: "voided", voidedAt: new Date(), receiptCount: 1, receiptSum: 1 });
    expect((await recomputeRemittanceBatchTx(terminal.tx as never, "org-1", "batch-1")).status)
      .toBe("voided");

    const overflow = balanceTx({ receiptCount: 2, receiptSum: 2_147_483_648 });
    await expect(recomputeRemittanceBatchTx(overflow.tx as never, "org-1", "batch-1"))
      .rejects.toMatchObject({ reason: "invalid_amount" });
  });

  it("refuses a missing batch and a concurrent status winner", async () => {
    const missing = balanceTx({});
    missing.tx.remittanceBatch.findFirst.mockResolvedValueOnce(null);
    await expect(recomputeRemittanceBatchTx(missing.tx as never, "org-1", "batch-1"))
      .rejects.toMatchObject({ reason: "batch_not_found" });

    const loser = balanceTx({ receiptCount: 1, receiptSum: 100_00 });
    loser.tx.remittanceBatch.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(recomputeRemittanceBatchTx(loser.tx as never, "org-1", "batch-1"))
      .rejects.toMatchObject({ reason: "batch_mismatch" });
  });
});

describe("createRemittanceBatchTx", () => {
  const valid = {
    requestId: "batch-request-1",
    payerLabel: "ACME Broker",
    receivedDate: new Date("2026-08-31T00:00:00.000Z"),
    statedTotalCents: 100_00,
    method: "ach",
  };

  it("verifies tenant pointers and creates a normalized batch", async () => {
    const create = vi.fn(async ({ data }) => ({ id: "batch-1", ...data }));
    const tx = {
      $executeRawUnsafe: vi.fn(),
      $queryRawUnsafe: vi.fn().mockResolvedValue([{ enabled: true }]),
      customer: { findFirst: vi.fn().mockResolvedValue({ id: "customer-1" }) },
      document: { findFirst: vi.fn().mockResolvedValue({ id: "doc-1" }) },
      remittanceBatch: { findFirst: vi.fn().mockResolvedValue(null), create },
    };
    const result = await createRemittanceBatchTx(tx as never, "org-1", {
      ...valid,
      customerId: " customer-1 ",
      sourceDocumentId: " doc-1 ",
      batchReference: " ACH-9 ",
    });
    expect(result).toMatchObject({
      deduplicated: false,
      batch: {
        requestId: "batch-request-1",
        customerId: "customer-1",
        sourceDocumentId: "doc-1",
        batchReference: "ACH-9",
      },
    });
  });

  it("returns an exact request replay and conflicts when that key carries changed facts", async () => {
    let stored: Record<string, unknown> | null = null;
    const tx = {
      $executeRawUnsafe: vi.fn(),
      $queryRawUnsafe: vi.fn().mockResolvedValue([{ enabled: true }]),
      customer: { findFirst: vi.fn() },
      document: { findFirst: vi.fn() },
      remittanceBatch: {
        findFirst: vi.fn(async () => stored),
        create: vi.fn(async ({ data }) => {
          stored = { id: "batch-1", ...data };
          return stored;
        }),
      },
    };
    const first = await createRemittanceBatchTx(tx as never, "org-1", valid);
    const replay = await createRemittanceBatchTx(tx as never, "org-1", valid);
    expect(first.deduplicated).toBe(false);
    expect(replay).toMatchObject({ deduplicated: true, batch: { id: "batch-1" } });
    expect(tx.remittanceBatch.create).toHaveBeenCalledTimes(1);
    await expect(createRemittanceBatchTx(tx as never, "org-1", {
      ...valid,
      statedTotalCents: 101_00,
    })).rejects.toMatchObject({ reason: "duplicate_conflict" });
  });

  it("rejects invalid money, method, and cross-tenant pointers", async () => {
    const tx = {
      $executeRawUnsafe: vi.fn(),
      $queryRawUnsafe: vi.fn().mockResolvedValue([{ enabled: true }]),
      customer: { findFirst: vi.fn().mockResolvedValue(null) },
      document: { findFirst: vi.fn().mockResolvedValue(null) },
      remittanceBatch: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() },
    };
    await expect(createRemittanceBatchTx(tx as never, "org-1", { ...valid, statedTotalCents: 0 }))
      .rejects.toMatchObject({ reason: "invalid_amount" });
    await expect(createRemittanceBatchTx(tx as never, "org-1", { ...valid, method: "bitcoin" }))
      .rejects.toMatchObject({ reason: "invalid_method" });
    await expect(createRemittanceBatchTx(tx as never, "org-1", { ...valid, customerId: "other" }))
      .rejects.toMatchObject({ reason: "batch_mismatch" });
  });
});
