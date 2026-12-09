import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyQboCollectedInferenceTx } from "./payment-inference";

const baseLocked = {
  id: "fin1",
  loadId: "load1",
  grossRate: 100_000,
  driverPay: 70_000,
  netProfit: 30_000,
  qboDocId: "QBO-1",
  paidAmountCents: 0,
  writeOffCents: 0,
  invoiceStatus: "Sent",
  invoiceNumber: "INV-1",
  invoicedAt: new Date("2026-08-01T00:00:00.000Z"),
  paidDate: null,
  paymentReference: "BANK-WINNER",
  load: { status: "Delivered", customerId: null, paymentMethod: "BILL" },
};

function fixture(over: Partial<typeof baseLocked> = {}, activeEconomicCount = 0) {
  const update = vi.fn(async () => ({}));
  const marker = vi.fn(async () => 0);
  const count = vi.fn(async () => activeEconomicCount);
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: "fin1" }]),
    $queryRawUnsafe: vi.fn(async () => [{ enabled: true }]),
    $executeRawUnsafe: marker,
    financials: {
      findFirst: vi.fn(async () => ({ ...baseLocked, ...over })),
      update,
    },
    invoicePayment: { count },
  } as unknown as Prisma.TransactionClient;
  return { tx, update, marker, count };
}

const args = {
  financialsId: "fin1",
  qboDocId: "QBO-1",
  feeAbsorbedCents: 6_000,
  observedAt: new Date("2026-09-01T12:00:00.000Z"),
};

describe("applyQboCollectedInferenceTx", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["a reverted invoice", { invoiceStatus: "Pending", invoiceNumber: null }],
    ["a cancelled load", { load: { ...baseLocked.load, status: "Cancelled" } }],
    ["an already-Paid lifecycle", { invoiceStatus: "Paid" }],
  ])("refuses %s before marker or write", async (_name, over) => {
    const f = fixture(over as Partial<typeof baseLocked>);

    await expect(applyQboCollectedInferenceTx(f.tx, "org1", args))
      .resolves.toEqual({ applied: false, reason: "sealed" });
    expect(f.count).not.toHaveBeenCalled();
    expect(f.marker).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
  });

  it("refuses stale QBO identity before inspecting ledger state", async () => {
    const f = fixture({ qboDocId: "QBO-WINNER" });

    await expect(applyQboCollectedInferenceTx(f.tx, "org1", args))
      .resolves.toEqual({ applied: false, reason: "stale" });
    expect(f.count).not.toHaveBeenCalled();
    expect(f.marker).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
  });

  it("leaves an active canonical ledger authoritative", async () => {
    const f = fixture({}, 1);

    await expect(applyQboCollectedInferenceTx(f.tx, "org1", args))
      .resolves.toEqual({ applied: false, reason: "ledger_managed" });
    expect(f.marker).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
  });
});
