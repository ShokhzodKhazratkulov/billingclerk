import { describe, expect, it, vi } from "vitest";
import {
  LoadPaymentRoleError,
  LoadPaymentStateStaleError,
  lockAndAssertLoadPaymentStateTx,
  lockAndPrepareLoadRepriceTx,
  resolveLoadPaymentIntent,
} from "./update-payment";

const base = (overrides: Record<string, unknown> = {}) => ({
  role: "admin",
  requestedInvoiceStatus: "Paid",
  currentInvoiceStatus: "Sent",
  paidAmountDollars: "9688.00",
  incomingPaymentReference: "ACH-7",
  currentPaymentReference: null,
  paymentVoidReason: null,
  ...overrides,
});

describe("resolveLoadPaymentIntent", () => {
  it("turns a Paid transition into one measured cents posting", () => {
    expect(resolveLoadPaymentIntent(base())).toMatchObject({
      ok: true,
      becomingPaid: true,
      paidAmountToPost: 968_800,
      paymentReferencePatch: "ACH-7",
      paymentReferenceForPosting: "ACH-7",
    });
  });

  it("carries an existing reference into the ledger without overwriting it", () => {
    expect(resolveLoadPaymentIntent(base({
      incomingPaymentReference: "NEW",
      currentPaymentReference: "BANK-ORIGINAL",
    }))).toMatchObject({
      ok: true,
      paymentReferencePatch: undefined,
      paymentReferenceForPosting: "BANK-ORIGINAL",
    });
  });

  it("blocks overwrite, reasonless reversal, drive-by cash, and dispatcher access", () => {
    expect(resolveLoadPaymentIntent(base({ currentInvoiceStatus: "Paid" })))
      .toMatchObject({ ok: false, rejection: { paidCorrectionBlocked: true } });
    expect(resolveLoadPaymentIntent(base({
      requestedInvoiceStatus: "Sent",
      currentInvoiceStatus: "Paid",
      paidAmountDollars: undefined,
      incomingPaymentReference: undefined,
    }))).toMatchObject({ ok: false, rejection: { paymentVoidReasonMissing: true } });
    expect(resolveLoadPaymentIntent(base({
      requestedInvoiceStatus: "Sent",
      currentInvoiceStatus: "Sent",
    }))).toMatchObject({ ok: false, rejection: { paymentReferenceRejected: true } });
    expect(resolveLoadPaymentIntent(base({ role: "dispatcher" })))
      .toMatchObject({ ok: false, rejection: { paidRoleBlocked: true } });
  });
});

describe("lockAndAssertLoadPaymentStateTx", () => {
  const observed = {
    id: "fin1",
    grossRate: 100_000,
    driverPay: 80_000,
    netProfit: 20_000,
    invoiceStatus: "Sent",
    paidAmountCents: null,
    writeOffCents: null,
    paidDate: null,
    paymentReference: null,
  };

  it("accepts the exact state under the Financials lock", async () => {
    const tx = {
      $queryRaw: vi.fn(async () => [{ id: "fin1" }]),
      $queryRawUnsafe: vi.fn().mockResolvedValue([{ enabled: true }]),
      $executeRawUnsafe: vi.fn(),
      financials: {
        findFirst: vi.fn(async () => ({
          ...observed,
          invoicedAt: new Date("2026-08-01T00:00:00.000Z"),
          invoiceNumber: "INV-1",
          loadId: "load1",
          load: { status: "Delivered", customerId: null, paymentMethod: "BILL" },
        })),
      },
    };

    await expect(lockAndAssertLoadPaymentStateTx(tx as never, "org1", observed))
      .resolves.toMatchObject(observed);
    expect(tx.$executeRawUnsafe)
      .toHaveBeenCalledWith("SET LOCAL app.acc1_canonical_write = 'on'");
  });

  it.each([
    { grossRate: 200_000 },
    { invoiceAccessorialCents: 25_000 },
    { driverPay: 90_000 },
    { netProfit: 10_000 },
    { invoiceStatus: "Paid" },
    { paidAmountCents: 10_000 },
    { writeOffCents: 5_000 },
    { paidDate: new Date("2026-08-31T00:00:00.000Z") },
    { paymentReference: "ACH-WINNER" },
  ])("rejects a pre-lock snapshot when the winner changed $invoiceStatus$paidAmountCents$writeOffCents$paidDate$paymentReference", async (changed) => {
    const tx = {
      $queryRaw: vi.fn(async () => [{ id: "fin1" }]),
      financials: {
        findFirst: vi.fn(async () => ({
          ...observed,
          ...changed,
          invoicedAt: null,
          invoiceNumber: "INV-1",
          loadId: "load1",
          load: { status: "Delivered", customerId: null, paymentMethod: "BILL" },
        })),
      },
    };

    await expect(lockAndAssertLoadPaymentStateTx(tx as never, "org1", observed))
      .rejects.toBeInstanceOf(LoadPaymentStateStaleError);
  });
});

describe("lockAndPrepareLoadRepriceTx", () => {
  const observed = {
    id: "fin1",
    grossRate: 100_000,
    driverPay: 80_000,
    netProfit: 20_000,
    invoiceStatus: "Paid",
    paidAmountCents: 100_000,
    writeOffCents: 0,
    paidDate: new Date("2026-08-31T00:00:00.000Z"),
    paymentReference: "ACH-1",
  };

  function tx(activeEconomicCount: number, lockedGrossRate = observed.grossRate) {
    return {
      $queryRaw: vi.fn(async () => [{ id: "fin1" }]),
      $queryRawUnsafe: vi.fn().mockResolvedValue([{ enabled: true }]),
      $executeRawUnsafe: vi.fn(),
      financials: {
        findFirst: vi.fn(async () => ({
          ...observed,
          grossRate: lockedGrossRate,
          invoicedAt: new Date("2026-08-01T00:00:00.000Z"),
          invoiceNumber: "INV-1",
          loadId: "load1",
          load: { status: "Delivered", customerId: null, paymentMethod: "BILL" },
        })),
      },
      invoicePayment: {
        count: vi.fn(async () => activeEconomicCount),
      },
    };
  }

  it("authorizes a gross edit with active ledger economics", async () => {
    const fake = tx(1);
    await expect(lockAndPrepareLoadRepriceTx(fake as never, "org1", observed, "admin"))
      .resolves.toBe(true);
    expect(fake.$queryRawUnsafe)
      .toHaveBeenCalledWith("SELECT public.acc1_canonical_writes_enabled() AS enabled");
    expect(fake.$executeRawUnsafe)
      .toHaveBeenCalledWith("SET LOCAL app.acc1_canonical_write = 'on'");
  });

  it("allows a gross edit with no active ledger row without opening the cutover gate", async () => {
    const fake = tx(0);
    await expect(lockAndPrepareLoadRepriceTx(fake as never, "org1", observed, "dispatcher"))
      .resolves.toBe(false);
    expect(fake.$queryRawUnsafe).not.toHaveBeenCalled();
    expect(fake.$executeRawUnsafe).not.toHaveBeenCalled();
  });

  it("rejects a gross snapshot that changed before the Financials lock", async () => {
    const fake = tx(1, 200_000);
    await expect(lockAndPrepareLoadRepriceTx(fake as never, "org1", observed, "admin"))
      .rejects.toBeInstanceOf(LoadPaymentStateStaleError);
    expect(fake.invoicePayment.count).not.toHaveBeenCalled();
  });

  it("rejects a dispatcher reprice with active ledger economics before authorization", async () => {
    const fake = tx(1);
    await expect(lockAndPrepareLoadRepriceTx(fake as never, "org1", observed, "dispatcher"))
      .rejects.toBeInstanceOf(LoadPaymentRoleError);
    expect(fake.$queryRawUnsafe).not.toHaveBeenCalled();
    expect(fake.$executeRawUnsafe).not.toHaveBeenCalled();
  });
});
