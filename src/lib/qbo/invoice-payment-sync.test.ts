import { beforeEach, describe, expect, it, vi } from "vitest";

const qboFetch = vi.fn();
vi.mock("@/lib/qbo/client", () => ({
  qboFetch: (...args: unknown[]) => qboFetch(...args),
}));

const captureError = vi.fn();
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => captureError(...args),
}));

const finFindFirst = vi.fn();
const finFindMany = vi.fn();
const finUpdate = vi.fn();
const finUpdateMany = vi.fn();
const auditCreate = vi.fn();
const qboGateQuery = vi.fn(async (...args: unknown[]) => {
  void args;
  return [{ enabled: true }];
});
const qboCanonicalMarker = vi.fn(async (...args: unknown[]) => {
  void args;
  return 0;
});
let latestFindManyRows: Array<Record<string, unknown>> = [];

vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) =>
    fn({
      $queryRaw: vi.fn(async (_strings: TemplateStringsArray, id: string) => [{ id }]),
      $queryRawUnsafe: (...args: unknown[]) => qboGateQuery(...args),
      $executeRawUnsafe: (...args: unknown[]) => qboCanonicalMarker(...args),
      financials: {
        findFirst: async (...args: unknown[]) => {
          const configured = await finFindFirst(...args);
          if (configured !== undefined) return configured;
          const query = args[0] as { where?: { id?: string } };
          const candidate = latestFindManyRows.find((row) => row.id === query.where?.id);
          const candidateLoad = candidate?.load as Record<string, unknown> | undefined;
          return candidate === undefined
            ? null
            : {
                invoiceStatus: "Sent",
                paidDate: null,
                paymentReference: null,
                ...candidate,
                load: {
                  status: "Delivered",
                  customerId: null,
                  paymentMethod: "BILL",
                  ...candidateLoad,
                },
              };
        },
        findMany: async (...args: unknown[]) => {
          const rows = await finFindMany(...args) as Array<Record<string, unknown>>;
          latestFindManyRows = rows;
          return rows;
        },
        update: (...args: unknown[]) => finUpdate(...args),
        updateMany: (...args: unknown[]) => finUpdateMany(...args),
      },
      invoicePayment: { count: vi.fn(async () => 0) },
      auditLog: { create: (...args: unknown[]) => auditCreate(...args) },
    }),
}));

import { syncPaymentsFromQbo } from "./invoice-sync";

beforeEach(() => {
  qboFetch.mockReset();
  captureError.mockReset();
  finFindFirst.mockReset();
  finFindMany.mockReset();
  finUpdate.mockReset();
  finUpdate.mockResolvedValue({});
  finUpdateMany.mockReset();
  finUpdateMany.mockResolvedValue({ count: 1 });
  auditCreate.mockReset();
  auditCreate.mockResolvedValue({});
  qboGateQuery.mockClear();
  qboCanonicalMarker.mockClear();
  latestFindManyRows = [];
});

describe("syncPaymentsFromQbo — never fabricates Paid (#21)", () => {
  it("does not mark paid for a zero-total zero-balance voided invoice", async () => {
    finFindMany.mockResolvedValue([{ id: "fin1", qboDocId: "QBO-1" }]);
    qboFetch.mockResolvedValueOnce({ Invoice: { Id: "QBO-1", TotalAmt: 0, Balance: 0 } });

    const result = await syncPaymentsFromQbo("org1");

    expect(result).toEqual({ checked: 1, markedPaid: 0, failed: 0 });
    expect(finUpdate).not.toHaveBeenCalled();
  });

  it("marks paid for a real total with zero balance", async () => {
    finFindMany.mockResolvedValue([{ id: "fin1", qboDocId: "QBO-1" }]);
    qboFetch.mockResolvedValueOnce({ Invoice: { Id: "QBO-1", TotalAmt: 100, Balance: 0 } });

    const result = await syncPaymentsFromQbo("org1");

    expect(result).toEqual({ checked: 1, markedPaid: 1, failed: 0 });
    expect(finUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ invoiceStatus: "Paid" }),
    }));
  });

  it("does not resurrect a locally voided invoice whose QBO document remains collected", async () => {
    finFindMany.mockResolvedValue([{ id: "fin-voided", qboDocId: "QBO-VOIDED" }]);
    finFindFirst.mockResolvedValue({
      id: "fin-voided",
      loadId: "load-voided",
      grossRate: 10_000,
      driverPay: 7_000,
      netProfit: 3_000,
      qboDocId: "QBO-VOIDED",
      paidAmountCents: 0,
      writeOffCents: 0,
      invoiceStatus: "Pending",
      invoiceNumber: null,
      invoicedAt: new Date("2026-08-01T00:00:00.000Z"),
      paidDate: null,
      paymentReference: null,
      load: { status: "Delivered", customerId: null, paymentMethod: "BILL" },
    });
    qboFetch.mockResolvedValueOnce({
      Invoice: { Id: "QBO-VOIDED", TotalAmt: 100, Balance: 0 },
    });

    const result = await syncPaymentsFromQbo("org1");

    expect(result).toEqual({ checked: 1, markedPaid: 0, failed: 0 });
    expect(finUpdate).not.toHaveBeenCalled();
    expect(qboCanonicalMarker).not.toHaveBeenCalled();
    expect(auditCreate).not.toHaveBeenCalled();
  });

  it("marks a factored short-pay Paid within the fee and records the fee", async () => {
    finFindMany.mockResolvedValue([{
      id: "fin1",
      qboDocId: "QBO-1",
      paymentReference: "RPM-REF-9",
      load: { customer: { quickPayFeePercent: 6 } },
    }]);
    qboFetch.mockResolvedValueOnce({ Invoice: { Id: "QBO-1", TotalAmt: 1000, Balance: 60 } });

    const result = await syncPaymentsFromQbo("org1");

    expect(result.markedPaid).toBe(1);
    expect(finUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        invoiceStatus: "Paid",
        paymentReference: "RPM-REF-9 · QuickPay fee $60.00 absorbed",
      }),
    }));
  });

  it("does not mark paid when the residual exceeds the broker fee", async () => {
    finFindMany.mockResolvedValue([{
      id: "fin1",
      qboDocId: "QBO-1",
      paymentReference: null,
      load: { customer: { quickPayFeePercent: 6 } },
    }]);
    qboFetch.mockResolvedValueOnce({ Invoice: { Id: "QBO-1", TotalAmt: 1000, Balance: 100 } });

    const result = await syncPaymentsFromQbo("org1");

    expect(result.markedPaid).toBe(0);
    expect(finUpdate).not.toHaveBeenCalled();
  });

  it("does not append a fee note for an exact-zero balance", async () => {
    finFindMany.mockResolvedValue([{
      id: "fin1",
      qboDocId: "QBO-1",
      paymentReference: "REF-1",
      load: { customer: { quickPayFeePercent: 6 } },
    }]);
    qboFetch.mockResolvedValueOnce({ Invoice: { Id: "QBO-1", TotalAmt: 1000, Balance: 0 } });

    const result = await syncPaymentsFromQbo("org1");

    expect(result.markedPaid).toBe(1);
    const call = finUpdate.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(call.data.invoiceStatus).toBe("Paid");
    expect("paymentReference" in call.data).toBe(false);
  });

  it("reports an isolated read-back failure and continues with later invoices", async () => {
    finFindMany.mockResolvedValue([
      { id: "fin-failed", qboDocId: "QBO-FAILED" },
      { id: "fin-paid", qboDocId: "QBO-PAID" },
    ]);
    const readBackError = new Error("QBO read-back unavailable");
    qboFetch
      .mockRejectedValueOnce(readBackError)
      .mockResolvedValueOnce({ Invoice: { Id: "QBO-PAID", TotalAmt: 200, Balance: 0 } });

    const result = await syncPaymentsFromQbo("org1");

    expect(result).toEqual({ checked: 2, markedPaid: 1, failed: 1 });
    expect(qboFetch).toHaveBeenCalledTimes(2);
    expect(captureError).toHaveBeenCalledWith(readBackError, {
      scope: "qbo.syncPayments",
      extra: {
        orgId: "org1",
        financialsId: "fin-failed",
        qboDocId: "QBO-FAILED",
      },
    });
    expect(finUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "fin-paid" },
      data: expect.objectContaining({ invoiceStatus: "Paid" }),
    }));
  });
});

describe("syncPaymentsFromQbo — P1 audit trail", () => {
  it("logs one qbo_sync audit row per marked-paid row", async () => {
    finFindMany.mockResolvedValue([
      { id: "finA", qboDocId: "QBO-A" },
      { id: "finB", qboDocId: "QBO-B" },
    ]);
    qboFetch
      .mockResolvedValueOnce({ Invoice: { Id: "QBO-A", TotalAmt: 100, Balance: 0 } })
      .mockResolvedValueOnce({ Invoice: { Id: "QBO-B", TotalAmt: 200, Balance: 0 } });

    const result = await syncPaymentsFromQbo("org1");

    expect(result.markedPaid).toBe(2);
    expect(auditCreate).toHaveBeenCalledTimes(2);
    const first = (auditCreate.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(first).toMatchObject({
      action: "financials.paid.qbo_sync",
      entityType: "Financials",
      entityId: "finA",
      userId: "system:qbo-sync",
      role: "system",
    });
    expect(String(first.changes)).toContain("QBO-A");
  });

  it("does not log for an invoice that is not collected", async () => {
    finFindMany.mockResolvedValue([{ id: "finC", qboDocId: "QBO-C" }]);
    qboFetch.mockResolvedValueOnce({ Invoice: { Id: "QBO-C", TotalAmt: 0, Balance: 0 } });

    const result = await syncPaymentsFromQbo("org1");

    expect(result.markedPaid).toBe(0);
    expect(auditCreate).not.toHaveBeenCalled();
  });

  it("carries the fee-absorbed note into audit changes", async () => {
    finFindMany.mockResolvedValue([{
      id: "finD",
      qboDocId: "QBO-D",
      paymentReference: null,
      load: { customer: { quickPayFeePercent: 6 } },
    }]);
    qboFetch.mockResolvedValueOnce({ Invoice: { Id: "QBO-D", TotalAmt: 1000, Balance: 60 } });

    await syncPaymentsFromQbo("org1");

    const data = (auditCreate.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(String(data.changes)).toContain("feeAbsorbedCents");
  });
});
