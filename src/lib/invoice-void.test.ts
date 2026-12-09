import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  lockFinancials: vi.fn(),
  authorize: vi.fn(),
  hasActivity: vi.fn(),
  resetDelivery: vi.fn(),
}));

vi.mock("@/lib/payments/payment-post-support", () => ({
  lockFinancialsTx: (...args: unknown[]) => mocks.lockFinancials(...args),
  authorizeCanonicalPaymentWriteTx: (...args: unknown[]) => mocks.authorize(...args),
  hasActiveEconomicPaymentTx: (...args: unknown[]) => mocks.hasActivity(...args),
}));
vi.mock("@/lib/invoice-void-cutover", () => ({ authorizeInvoiceVoidTx: vi.fn() }));
vi.mock("@/lib/invoice-resend", () => ({
  recordInvoiceDeliveryReset: (...args: unknown[]) => mocks.resetDelivery(...args),
}));

import { voidInvoiceTx } from "@/lib/invoice-void";

const findLoad = vi.fn();
const updateFinancials = vi.fn();
const tx = {
  load: { findFirst: findLoad },
  financials: { updateMany: updateFinancials },
};

function load(invoiceStatus: string, invoiceNumber: string | null = "INV-42") {
  return {
    id: "load1",
    loadNumber: "L-100",
    financials: { id: "fin1", invoiceStatus, invoiceNumber },
  };
}

const args = {
  loadId: "load1",
  reason: "Reissue correction",
  expectedInvoiceNumber: "INV-42",
  actor: { userId: "u1", email: "acct@example.com" },
};

beforeEach(() => {
  vi.resetAllMocks();
  findLoad.mockResolvedValue(load("Sent"));
  updateFinancials.mockResolvedValue({ count: 1 });
  mocks.lockFinancials.mockResolvedValue({ id: "fin1" });
  mocks.hasActivity.mockResolvedValue(false);
  mocks.authorize.mockResolvedValue(undefined);
  mocks.resetDelivery.mockResolvedValue(undefined);
});

describe("voidInvoiceTx", () => {
  it("hides a missing or cross-org load without taking a lock", async () => {
    findLoad.mockResolvedValue(null);
    await expect(voidInvoiceTx(tx as never, "org1", args)).resolves.toEqual({ kind: "not_found" });
    expect(mocks.lockFinancials).not.toHaveBeenCalled();
  });

  it("refuses a request that began against an already-Paid invoice", async () => {
    findLoad.mockResolvedValue(load("Paid"));
    await expect(voidInvoiceTx(tx as never, "org1", args)).resolves.toEqual({
      kind: "invalid_status",
      priorStatus: "Paid",
    });
    expect(mocks.lockFinancials).not.toHaveBeenCalled();
    expect(mocks.authorize).not.toHaveBeenCalled();
  });

  it.each(["Invoiced", "Sent", "Overdue"])("reverts %s under the shared payment lock", async (status) => {
    findLoad.mockResolvedValue(load(status));
    const result = await voidInvoiceTx(tx as never, "org1", args);
    expect(mocks.lockFinancials).toHaveBeenCalledWith(tx, "org1", "fin1", true);
    expect(mocks.authorize).toHaveBeenCalledWith(tx);
    expect(updateFinancials).toHaveBeenCalledWith({
      where: { id: "fin1", orgId: "org1", invoiceStatus: status },
      data: { invoiceStatus: "Pending", invoiceNumber: null, invoiceVoidedAt: expect.any(Date) },
    });
    expect(mocks.resetDelivery).toHaveBeenCalledWith(tx, "org1", "load1");
    expect(result).toMatchObject({ kind: "reverted", priorStatus: status });
  });

  it("preserves cash when a payment wins the lock", async () => {
    findLoad.mockResolvedValueOnce(load("Sent")).mockResolvedValueOnce(load("Paid"));
    mocks.lockFinancials.mockResolvedValue({ id: "fin1", paidAmountCents: 100000 });
    await expect(voidInvoiceTx(tx as never, "org1", args)).resolves.toEqual({ kind: "activity_present" });
    expect(updateFinancials).not.toHaveBeenCalled();
  });

  it("refuses any active reduction instead of silently reversing posted history", async () => {
    mocks.hasActivity.mockResolvedValue(true);
    await expect(voidInvoiceTx(tx as never, "org1", args)).resolves.toEqual({ kind: "activity_present" });
    expect(updateFinancials).not.toHaveBeenCalled();
  });

  it("refuses a stale invoice number and blank reason", async () => {
    await expect(voidInvoiceTx(tx as never, "org1", { ...args, expectedInvoiceNumber: "INV-OLD" })).resolves.toEqual({ kind: "conflict" });
    await expect(voidInvoiceTx(tx as never, "org1", { ...args, reason: " " })).rejects.toThrow("reason");
    expect(updateFinancials).not.toHaveBeenCalled();
  });

  it("does not undo an unrelated terminal transition that won before the lock", async () => {
    findLoad.mockResolvedValueOnce(load("Sent")).mockResolvedValueOnce(load("Pending", null));
    await expect(voidInvoiceTx(tx as never, "org1", args)).resolves.toEqual({ kind: "conflict" });
    expect(mocks.authorize).not.toHaveBeenCalled();
    expect(updateFinancials).not.toHaveBeenCalled();
  });

  it("refuses to clear the invoice when reversal cannot reopen a Paid state", async () => {
    findLoad
      .mockResolvedValueOnce(load("Sent"))
      .mockResolvedValueOnce(load("Paid"))
      .mockResolvedValueOnce(load("Paid"));
    await expect(voidInvoiceTx(tx as never, "org1", args)).resolves.toEqual({ kind: "conflict" });
    expect(updateFinancials).not.toHaveBeenCalled();
  });

  it("returns conflict and skips the functional reset when compare-and-set loses", async () => {
    updateFinancials.mockResolvedValue({ count: 0 });
    await expect(voidInvoiceTx(tx as never, "org1", args)).resolves.toEqual({ kind: "conflict" });
    expect(mocks.resetDelivery).not.toHaveBeenCalled();
  });

  it("fails the transaction when the functional delivery reset cannot be recorded", async () => {
    mocks.resetDelivery.mockRejectedValue(new Error("reset unavailable"));
    await expect(voidInvoiceTx(tx as never, "org1", args)).rejects.toThrow("reset unavailable");
  });
});
