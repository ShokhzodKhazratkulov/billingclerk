/**
 * recompute-paid.test.ts
 * Pure-logic tests for the recompute output using a mock transaction client.
 * No live DB required. Tests the B-2 example and null semantics.
 *
 * The actual cache writes go through a real DB in the DB suite (phase 2).
 * These unit tests verify the business logic in isolation.
 */
import { describe, it, expect, vi, type Mock } from "vitest";

// We test the recompute logic by mocking the Prisma transaction client.
// The module uses tx.financials.findFirst, tx.invoicePayment.aggregate,
// and tx.financials.updateMany.

/**
 * Build a minimal mock tx that satisfies the recomputePaidTx call shape.
 * financials.findFirst returns the given row;
 * invoicePayment.aggregate returns given counts/sums;
 * financials.updateMany returns { count: 1 } by default.
 */
function buildMockTx(opts: {
  fin: {
    id: string;
    grossRate: number;
    invoiceStatus: string;
    paidDate: Date | null;
    paidAmountCents: number | null;
    writeOffCents: number | null;
  };
  receiptCount?: number;
  receiptSum?: number;
  writeOffCount?: number;
  writeOffSum?: number;
  totalLedgerRows?: number;
  paymentMethod?: "BILL" | "COD";
  updateCount?: number;
}) {
  const {
    fin,
    receiptCount = 0,
    receiptSum = 0,
    writeOffCount = 0,
    writeOffSum = 0,
    totalLedgerRows = receiptCount + writeOffCount,
    paymentMethod = "BILL",
    updateCount = 1,
  } = opts;

  let written = { ...fin, load: { paymentMethod } };

  const aggregateMock = vi.fn()
    .mockResolvedValueOnce({ _count: { id: receiptCount }, _sum: { amountCents: receiptSum || null } })
    .mockResolvedValueOnce({ _count: { id: writeOffCount }, _sum: { amountCents: writeOffSum || null } });

  return {
    financials: {
      findFirst: vi.fn().mockImplementation(() => Promise.resolve(written)),
      updateMany: vi.fn().mockImplementation(({ data }) => {
        if (updateCount === 1) written = { ...written, ...data };
        return Promise.resolve({ count: updateCount });
      }),
    },
    invoicePayment: {
      aggregate: aggregateMock,
      count: vi.fn().mockResolvedValue(totalLedgerRows),
    },
  };
}

// Import recomputePaidTx after vitest setup. The module imports "server-only"
// which vitest resolves via the alias in vitest.config.ts.
const { recomputePaidTx } = await import("@/lib/payments/recompute-paid");

describe("recomputePaidTx -- B-2 example: 9688 receipt + 312 shortpay", () => {
  const GROSS = 1_000_000;
  const RECEIPT = 968_800;
  const SHORTPAY = 31_200;

  it("a 9688 receipt with a 312 damage shortpay closes the invoice (B-2)", async () => {
    const tx = buildMockTx({
      fin: {
        id: "fin1", grossRate: GROSS, invoiceStatus: "Sent",
        paidDate: null, paidAmountCents: null, writeOffCents: null,
      },
      receiptCount: 1, receiptSum: RECEIPT,
      writeOffCount: 1, writeOffSum: SHORTPAY,
    });

    const result = await recomputePaidTx(tx as never, "org1", "fin1");

    expect(result.after.paidAmountCents).toBe(RECEIPT);
    expect(result.after.writeOffCents).toBe(SHORTPAY);
    expect(result.becamePaid).toBe(true);
    expect(result.becameUnpaid).toBe(false);
    // The updateMany data must include paidAmountCents and writeOffCents.
    const updateCall = (tx.financials.updateMany as Mock).mock.calls[0][0];
    expect(updateCall.data.paidAmountCents).toBe(RECEIPT);
    expect(updateCall.data.writeOffCents).toBe(SHORTPAY);
    expect(updateCall.data.invoiceStatus).toBe("Paid");
  });

  it("reversing the receipt leaves paidAmountCents=0, writeOffCents=312, balance open", async () => {
    // After reversal: receipt voided, shortpay still active.
    const tx = buildMockTx({
      fin: {
        id: "fin1", grossRate: GROSS, invoiceStatus: "Paid",
        paidDate: new Date("2026-01-15"), paidAmountCents: RECEIPT, writeOffCents: SHORTPAY,
      },
      receiptCount: 0, receiptSum: 0,     // receipt voided
      writeOffCount: 1, writeOffSum: SHORTPAY,  // shortpay still active
    });

    const result = await recomputePaidTx(tx as never, "org1", "fin1");

    expect(result.after.paidAmountCents).toBe(0);   // sum of zero active receipts
    expect(result.after.writeOffCents).toBe(SHORTPAY);
    expect(result.becamePaid).toBe(false);
    expect(result.becameUnpaid).toBe(true);  // was Paid, now reopened
    const updateCall = (tx.financials.updateMany as Mock).mock.calls[0][0];
    expect(updateCall.data.invoiceStatus).toBe("Sent");
    expect(updateCall.data.paidDate).toBeNull();
  });

  it("reversing the last economic row clears caches instead of preserving the legacy value", async () => {
    const tx = buildMockTx({
      fin: {
        id: "fin-last", grossRate: 500_000, invoiceStatus: "Paid",
        paidDate: new Date("2026-01-15"), paidAmountCents: 500_000, writeOffCents: 0,
      },
      receiptCount: 0,
      writeOffCount: 0,
      // The voided original plus its audit-only reversal still exist.
      totalLedgerRows: 2,
    });

    const result = await recomputePaidTx(tx as never, "org1", "fin-last", {
      preserveLegacyWithoutLedger: false,
    });

    expect(result.after).toEqual({ paidAmountCents: null, writeOffCents: null });
    expect(result.becameUnpaid).toBe(true);
    expect((tx.financials.updateMany as Mock).mock.calls[0][0].data)
      .toMatchObject({ invoiceStatus: "Sent", paidDate: null });
  });
});

describe("recomputePaidTx -- null semantics", () => {
  it("no active rows + no legacy cache => both caches null", async () => {
    const tx = buildMockTx({
      fin: {
        id: "fin2", grossRate: 500_000, invoiceStatus: "Sent",
        paidDate: null, paidAmountCents: null, writeOffCents: null,
      },
      receiptCount: 0, writeOffCount: 0,
    });

    const result = await recomputePaidTx(tx as never, "org1", "fin2");

    expect(result.after.paidAmountCents).toBeNull();
    expect(result.after.writeOffCents).toBeNull();
    expect(result.becamePaid).toBe(false);
  });

  it("no active ledger rows but legacy non-null cache => preserved (rolling-deploy)", async () => {
    const tx = buildMockTx({
      fin: {
        id: "fin3", grossRate: 500_000, invoiceStatus: "Paid",
        paidDate: new Date(), paidAmountCents: 500_000, writeOffCents: null,
      },
      receiptCount: 0, writeOffCount: 0,
    });

    const result = await recomputePaidTx(tx as never, "org1", "fin3");

    // Legacy value preserved; updateMany NOT called.
    expect(result.after.paidAmountCents).toBe(500_000);
    expect((tx.financials.updateMany as Mock).mock.calls).toHaveLength(0);
  });

  it("explicitly disabling rolling preservation clears a ledger-less legacy cache", async () => {
    const tx = buildMockTx({
      fin: {
        id: "fin3-clear", grossRate: 500_000, invoiceStatus: "Paid",
        paidDate: new Date(), paidAmountCents: 500_000, writeOffCents: null,
      },
      totalLedgerRows: 0,
    });

    const result = await recomputePaidTx(tx as never, "org1", "fin3-clear", {
      preserveLegacyWithoutLedger: false,
    });

    expect(result.after).toEqual({ paidAmountCents: null, writeOffCents: null });
    expect(result.becameUnpaid).toBe(true);
  });
});

describe("recomputePaidTx -- status transitions", () => {
  it("partial receipt does not close the invoice", async () => {
    const tx = buildMockTx({
      fin: {
        id: "fin4", grossRate: 1_000_000, invoiceStatus: "Sent",
        paidDate: null, paidAmountCents: null, writeOffCents: null,
      },
      receiptCount: 1, receiptSum: 500_000,
      writeOffCount: 0,
    });

    const result = await recomputePaidTx(tx as never, "org1", "fin4");

    expect(result.after.paidAmountCents).toBe(500_000);
    expect(result.after.writeOffCents).toBe(0);
    expect(result.becamePaid).toBe(false);
  });

  it("overpayment is recorded as-is (not clamped)", async () => {
    const tx = buildMockTx({
      fin: {
        id: "fin5", grossRate: 1_000_000, invoiceStatus: "Sent",
        paidDate: null, paidAmountCents: null, writeOffCents: null,
      },
      receiptCount: 1, receiptSum: 1_100_000,
      writeOffCount: 0,
    });

    const result = await recomputePaidTx(tx as never, "org1", "fin5");

    expect(result.after.paidAmountCents).toBe(1_100_000);
    expect(result.becamePaid).toBe(true);
  });

  it("a reversed COD receipt reopens to Pending, never billed-unpaid Sent", async () => {
    const tx = buildMockTx({
      fin: {
        id: "fin-cod", grossRate: 100_000, invoiceStatus: "Paid",
        paidDate: new Date(), paidAmountCents: 100_000, writeOffCents: 0,
      },
      paymentMethod: "COD",
      totalLedgerRows: 2,
    });

    await recomputePaidTx(tx as never, "org1", "fin-cod", {
      preserveLegacyWithoutLedger: false,
    });

    expect((tx.financials.updateMany as Mock).mock.calls[0][0].data.invoiceStatus)
      .toBe("Pending");
  });
});

describe("recomputePaidTx -- error cases", () => {
  it("refuses an aggregate that cannot fit the Int cache", async () => {
    const tx = buildMockTx({
      fin: {
        id: "fin-overflow", grossRate: 1_000_000, invoiceStatus: "Sent",
        paidDate: null, paidAmountCents: null, writeOffCents: null,
      },
      receiptCount: 2,
      receiptSum: 2_147_483_648,
    });

    await expect(recomputePaidTx(tx as never, "org1", "fin-overflow"))
      .rejects.toMatchObject({ reason: "cache_overflow" });
    expect((tx.financials.updateMany as Mock).mock.calls).toHaveLength(0);
  });

  it("throws RecomputeError not_found when Financials row is absent", async () => {
    const tx = {
      financials: { findFirst: vi.fn().mockResolvedValue(null), updateMany: vi.fn() },
      invoicePayment: { aggregate: vi.fn(), count: vi.fn() },
    };

    await expect(recomputePaidTx(tx as never, "org1", "missing-id"))
      .rejects.toMatchObject({ reason: "not_found" });
  });

  it("throws RecomputeError update_failed when updateMany returns 0 rows", async () => {
    const tx = buildMockTx({
      fin: {
        id: "fin6", grossRate: 1_000_000, invoiceStatus: "Sent",
        paidDate: null, paidAmountCents: null, writeOffCents: null,
      },
      receiptCount: 1, receiptSum: 1_000_000,
      writeOffCount: 0,
      updateCount: 0,  // simulate concurrent deletion
    });

    await expect(recomputePaidTx(tx as never, "org1", "fin6"))
      .rejects.toMatchObject({ reason: "update_failed" });
  });
});
