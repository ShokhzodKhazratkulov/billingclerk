import { beforeEach, describe, expect, it, vi } from "vitest";

const session = { orgId: "org1", role: "admin", email: "admin@tenant.com", userId: "u1" };
const auditWriter = vi.hoisted(() => vi.fn(async () => {}));
const paymentMocks = vi.hoisted(() => ({
  postPayment: vi.fn(async (
    _tx: unknown,
    _orgId: string,
    args: { financialsId: string; amountCents: number },
  ) => ({
    payment: { id: "payment1", orgId: "org1", financialsId: args.financialsId },
    recompute: {
      before: { paidAmountCents: null, writeOffCents: null },
      after: { paidAmountCents: args.amountCents, writeOffCents: 0 },
      becamePaid: true,
      becameUnpaid: false,
    },
    deduplicated: false,
  })),
  lockFinancialsTx: vi.fn<
    (tx: unknown, orgId: string, financialsId: string) => Promise<Record<string, unknown>>
  >(async () => ({ id: "fin1" })),
  authorizeCanonicalPaymentWriteTx: vi.fn<
    (tx: unknown) => Promise<void>
  >(async () => {}),
  recomputePaid: vi.fn<
    (tx: unknown, orgId: string, financialsId: string) => Promise<{
      before: { paidAmountCents: number; writeOffCents: number };
      after: { paidAmountCents: number; writeOffCents: number };
      becamePaid: boolean;
      becameUnpaid: boolean;
    }>
  >(async () => ({
    before: { paidAmountCents: 100_000, writeOffCents: 0 },
    after: { paidAmountCents: 100_000, writeOffCents: 0 },
    becamePaid: false,
    becameUnpaid: true,
  })),
  reverseAll: vi.fn<
    (tx: unknown, orgId: string, args: unknown) => Promise<{ reversed: number }>
  >(async () => ({ reversed: 1 })),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/require-auth", () => ({ requireOrgSession: vi.fn(async () => session) }));
vi.mock("@/lib/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit")>();
  return { ...actual, logAction: auditWriter };
});
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: auditWriter }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/telegram/notify-driver", () => ({ notifyDriverAssigned: vi.fn(async () => {}) }));
vi.mock("@/lib/customer", () => ({
  resolveCustomerId: vi.fn(async () => ({ id: "cus1", status: "Active" })),
}));
vi.mock("@/lib/credit-limit-server", () => ({
  evaluateCustomerCreditForLoadTx: vi.fn(async () => null),
}));
vi.mock("@/lib/p6/legacy-sync", () => import("@/test/p6-legacy-sync-mock"));
vi.mock("@/lib/trips/ownership", () => ({
  takeLoadOwnerLock: vi.fn(async () => {}),
  readActiveTripOwner: vi.fn(async () => null),
}));
vi.mock("@/lib/payments/post-payment", () => ({
  postPayment: (...args: unknown[]) => paymentMocks.postPayment(
    ...args as [unknown, string, { financialsId: string; amountCents: number }]
  ),
}));
vi.mock("@/lib/payments/payment-post-support", () => ({
  lockFinancialsTx: (...args: [unknown, string, string]) => paymentMocks.lockFinancialsTx(...args),
  authorizeCanonicalPaymentWriteTx: (...args: [unknown]) =>
    paymentMocks.authorizeCanonicalPaymentWriteTx(...args),
  hasActiveEconomicPaymentTx: async (
    tx: { invoicePayment: { count: () => Promise<number> } },
  ) => (await tx.invoicePayment.count()) > 0,
}));
vi.mock("@/lib/payments/reverse-all", () => ({
  reverseAllActivePaymentsTx: (...args: [unknown, string, unknown]) => paymentMocks.reverseAll(...args),
}));
vi.mock("@/lib/payments/recompute-paid", () => ({
  recomputePaidTx: (...args: [unknown, string, string]) => paymentMocks.recomputePaid(...args),
}));

import { PUT } from "./route";
import { put, txFor, writtenFinancials } from "./route-fixtures";

let currentTx: ReturnType<typeof txFor>;
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => unknown) => fn(currentTx)),
}));

beforeEach(() => {
  vi.clearAllMocks();
  session.role = "admin";
  paymentMocks.lockFinancialsTx.mockImplementation(async () => {
    const fin = await currentTx.financials.findFirst();
    return {
      ...fin,
      loadId: "load1",
      load: { status: "Delivered", customerId: null, paymentMethod: "BILL" },
    };
  });
});

describe("PUT /api/loads — AR-agent substrate: paidAmountCents capture", () => {
  it("403s a dispatcher's direct received-payment mutation before any write", async () => {
    session.role = "dispatcher";
    currentTx = txFor({ fin: { invoiceStatus: "Invoiced", paidDate: null } });
    const res = await PUT(put({
      id: "load1",
      financials: { invoiceStatus: "Paid", paidAmountCents: 1000 },
    }));
    expect(res.status).toBe(403);
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("still allows a dispatcher to make an operational notes edit", async () => {
    session.role = "dispatcher";
    currentTx = txFor({});
    const res = await PUT(put({ id: "load1", additionalNotes: "Checked in" }));
    expect(res.status).toBe(200);
    expect(currentTx._update).toHaveBeenCalled();
  });

  it("400s a Paid transition with NO amount", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Invoiced", paidDate: null } });
    const res = await PUT(put({ id: "load1", financials: { invoiceStatus: "Paid" } }));
    expect(res.status).toBe(400);
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("converts dollars to cents before delegating a Paid transition", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Invoiced", paidDate: null, grossRate: 185000 } });
    const res = await PUT(put({
      id: "load1",
      financials: { invoiceStatus: "Paid", paidAmountCents: 1850.5 },
    }));
    expect(res.status).toBe(200);
    expect(paymentMocks.postPayment).toHaveBeenCalledWith(
      currentTx,
      "org1",
      expect.objectContaining({ amountCents: 185050 }),
    );
  });

  it("409s without writes when a canonical payment changes state before the lock", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Invoiced", paidDate: null, grossRate: 185000 } });
    paymentMocks.lockFinancialsTx.mockResolvedValueOnce({
      id: "fin1",
      loadId: "load1",
      invoiceStatus: "Paid",
      paidAmountCents: 185_000,
      writeOffCents: 0,
      paidDate: new Date("2026-08-31T00:00:00.000Z"),
      paymentReference: "ACH-WINNER",
      invoicedAt: new Date("2026-08-01T00:00:00.000Z"),
      invoiceNumber: "INV-1",
      load: { status: "Delivered", customerId: null, paymentMethod: "BILL" },
    });

    const res = await PUT(put({
      id: "load1",
      financials: { invoiceStatus: "Paid", paidAmountCents: 1850 },
    }));

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ code: "LOAD_PAYMENT_STATE_STALE" });
    expect(currentTx._update).not.toHaveBeenCalled();
    expect(paymentMocks.postPayment).not.toHaveBeenCalled();
  });

  it("409s without posting when a supported gross correction wins before the lock", async () => {
    currentTx = txFor({
      fin: {
        grossRate: 100_000,
        driverPay: 0,
        netProfit: 100_000,
        invoiceStatus: "Invoiced",
        paidDate: null,
      },
    });
    paymentMocks.lockFinancialsTx.mockResolvedValueOnce({
      id: "fin1",
      loadId: "load1",
      grossRate: 200_000,
      driverPay: 0,
      netProfit: 200_000,
      invoiceStatus: "Invoiced",
      paidAmountCents: null,
      writeOffCents: null,
      paidDate: null,
      paymentReference: null,
      invoicedAt: new Date("2026-08-01T00:00:00.000Z"),
      invoiceNumber: "INV-1",
      load: { status: "Delivered", customerId: null, paymentMethod: "BILL" },
    });

    const res = await PUT(put({
      id: "load1",
      financials: { invoiceStatus: "Paid", paidAmountCents: 1000 },
    }));

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ code: "LOAD_PAYMENT_STATE_STALE" });
    expect(currentTx._update).not.toHaveBeenCalled();
    expect(paymentMocks.postPayment).not.toHaveBeenCalled();
  });

  it("rejects a payment reference on a non-Paid invoice", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Pending", paymentReference: null } });
    const res = await PUT(put({
      id: "load1",
      financials: { invoiceStatus: "Sent", paymentReference: "Check 1042" },
    }));
    expect(res.status).toBe(400);
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("posts a partial receipt without clamping it to gross", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Invoiced", paidDate: null, grossRate: 200000 } });
    const res = await PUT(put({
      id: "load1",
      financials: { invoiceStatus: "Paid", paidAmountCents: 1500 },
    }));
    expect(res.status).toBe(200);
    expect(paymentMocks.postPayment).toHaveBeenCalledWith(
      currentTx,
      "org1",
      expect.objectContaining({ amountCents: 150000, direction: "receipt" }),
    );
  });

  it("refuses a paidAmountCents overwrite while already Paid", async () => {
    currentTx = txFor({
      fin: { invoiceStatus: "Paid", paidDate: new Date("2026-06-15"), grossRate: 100000 },
    });
    const res = await PUT(put({
      id: "load1",
      financials: { invoiceStatus: "Paid", paidAmountCents: 950 },
    }));
    expect(res.status).toBe(409);
    expect(paymentMocks.postPayment).not.toHaveBeenCalled();
  });

  it("requires a reason rather than directly clearing caches when leaving Paid", async () => {
    currentTx = txFor({
      fin: { invoiceStatus: "Paid", paidDate: new Date("2026-06-15"), grossRate: 100000 },
    });
    const res = await PUT(put({ id: "load1", financials: { invoiceStatus: "Sent" } }));
    expect(res.status).toBe(400);
    expect(paymentMocks.reverseAll).not.toHaveBeenCalled();
  });

  it("400s a garbage paidAmountCents rather than writing zero", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Invoiced", paidDate: null } });
    const res = await PUT(put({
      id: "load1",
      financials: { invoiceStatus: "Paid", paidAmountCents: -50 },
    }));
    expect(res.status).toBe(400);
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("400s drive-by cash on a non-Paid row", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Invoiced", paidDate: null } });
    const res = await PUT(put({
      id: "load1",
      financials: { invoiceStatus: "Sent", paidAmountCents: 1000 },
    }));
    expect(res.status).toBe(400);
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("treats an empty-string amount as absent on a Paid transition", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Invoiced", paidDate: null } });
    const res = await PUT(put({
      id: "load1",
      financials: { invoiceStatus: "Paid", paidAmountCents: "" },
    }));
    expect(res.status).toBe(400);
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("ignores an empty-string amount on a staying-Paid re-save", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Paid", paidDate: new Date("2026-06-15") } });
    const res = await PUT(put({
      id: "load1",
      financials: { invoiceStatus: "Paid", paidAmountCents: "" },
    }));
    expect(res.status).toBe(200);
    expect("paidAmountCents" in writtenFinancials(currentTx)!).toBe(false);
  });
});
