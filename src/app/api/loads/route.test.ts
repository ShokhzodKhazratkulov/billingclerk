import { vi, describe, it, expect, beforeEach } from "vitest";
import type { CustomerCreditDecision } from "@/lib/credit-limit";

const session = { orgId: "org1", role: "admin", email: "admin@tenant.com", userId: "u1" };
const auditWriter = vi.hoisted(() => vi.fn(async () => {}));
const paymentMocks = vi.hoisted(() => ({
  postPayment: vi.fn(async (_tx: unknown, _orgId: string, args: { financialsId: string; amountCents: number }) => ({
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
const evaluateCustomerCreditForLoadTx = vi.hoisted(() => vi.fn<
  () => Promise<CustomerCreditDecision | null>
>(async () => null));

vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/require-auth", () => ({ requireOrgSession: vi.fn(async () => session) }));
vi.mock("@/lib/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit")>();
  return { ...actual, logAction: auditWriter };
});
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: auditWriter }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/telegram/notify-driver", () => ({ notifyDriverAssigned: vi.fn(async () => {}) }));
vi.mock("@/lib/customer", () => ({ resolveCustomerId: vi.fn(async () => ({ id: "cus1", status: "Active" })) }));
vi.mock("@/lib/p6/legacy-sync", () => import("@/test/p6-legacy-sync-mock"));
vi.mock("@/lib/credit-limit-server", () => ({ evaluateCustomerCreditForLoadTx }));
vi.mock("@/lib/trips/ownership", () => ({
  takeLoadOwnerLock: vi.fn(async () => {}),
  readActiveTripOwner: vi.fn(async () => null),
}));
vi.mock("@/lib/payments/post-payment", () => ({
  postPayment: (...args: unknown[]) => paymentMocks.postPayment(...args as [unknown, string, { financialsId: string; amountCents: number }]),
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
let currentTx: ReturnType<typeof txFor>;
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_o: string, fn: (tx: unknown) => unknown) => fn(currentTx)),
}));

import { PATCH, PUT, POST } from "./route";
import { logAction } from "@/lib/audit";
import { resolveCustomerId } from "@/lib/customer";
import { notifyDriverAssigned } from "@/lib/telegram/notify-driver";
import { withOrg } from "@/lib/with-org";
import { PostPaymentError } from "@/lib/payments/payment-errors";
import { readActiveTripOwner } from "@/lib/trips/ownership";
import {
  createdFinancials,
  patch,
  post,
  put,
  txFor,
  writtenFinancials,
} from "./route-fixtures";

const logActionMock = logAction as unknown as ReturnType<typeof vi.fn>;
const resolveCustomerIdMock = resolveCustomerId as unknown as ReturnType<typeof vi.fn>;
const notifyDriverAssignedMock = notifyDriverAssigned as unknown as ReturnType<typeof vi.fn>;
const withOrgMock = withOrg as unknown as ReturnType<typeof vi.fn>;
const readActiveTripOwnerMock = readActiveTripOwner as unknown as ReturnType<typeof vi.fn>;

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

describe("POST /api/loads — ACC-10 credit enforcement", () => {
  it("refuses block mode server-side using the resolved customer even though the client sends no customer id", async () => {
    currentTx = txFor({});
    evaluateCustomerCreditForLoadTx.mockResolvedValueOnce({
      customerId: "cus1",
      limitCents: 100_000,
      exposureCents: 90_000,
      mode: "block",
      asOf: "2026-09-01T12:00:00.000Z",
      verdict: "block",
      overByCents: 40_000,
    });
    const response = await POST(post({ customerName: "Broker", grossRate: 500 }));
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: "CUSTOMER_CREDIT_LIMIT" });
    expect(currentTx._create).not.toHaveBeenCalled();
  });

  it("does not refuse warn mode", async () => {
    currentTx = txFor({});
    evaluateCustomerCreditForLoadTx.mockResolvedValueOnce({
      customerId: "cus1",
      limitCents: 100_000,
      exposureCents: 90_000,
      mode: "warn",
      asOf: "2026-09-01T12:00:00.000Z",
      verdict: "warn",
      overByCents: 40_000,
    });
    expect((await POST(post({ customerName: "Broker", grossRate: 500 }))).status).toBe(200);
    expect(currentTx._create).toHaveBeenCalledOnce();
  });
});

describe("PUT /api/loads — additional notes persistence", () => {
  it("writes additionalNotes instead of silently stripping it at validation", async () => {
    currentTx = txFor({});

    const res = await PUT(put({ id: "load1", additionalNotes: "Called broker" }));

    expect(res.status).toBe(200);
    expect(currentTx._update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ additionalNotes: "Called broker" }),
      })
    );
  });
});

describe("PATCH /api/loads — board ordering", () => {
  it("persists one governed batch before the primary move and audits PATCH", async () => {
    currentTx = txFor({
      status: "Pending", deliveryDate: null,
      driver: { id: "driver2", marginPercent: 20 },
      boardRows: [
        { id: "load2", orderId: null, boardPosition: 1, driverId: "driver2", pickupDate: new Date("2026-07-15T00:00:00Z") },
        { id: "load1", orderId: null, boardPosition: 1, driverId: null, pickupDate: new Date("2026-07-14T00:00:00Z") },
      ],
    });
    const res = await PATCH(patch({ id: "load1", driverId: "driver2", pickupDate: "2026-07-15",
      boardPositions: [{ id: "load2", position: 1 }, { id: "load1", position: 2 }],
      expectedBoardState: [
        { id: "load2", position: 1, driverId: "driver2", pickupDay: "2026-07-15" },
        { id: "load1", position: 1, driverId: null, pickupDay: "2026-07-14" },
      ] }));
    expect(res.status).toBe(200);
    expect(currentTx._boardUpdateMany).toHaveBeenCalledTimes(2);
    expect(currentTx._boardUpdateMany.mock.invocationCallOrder.at(-1))
      .toBeLessThan(currentTx._update.mock.invocationCallOrder[0]);
    expect(logActionMock).toHaveBeenCalledWith(expect.objectContaining({ orgId: "org1" }),
      expect.objectContaining({ route: "PATCH /api/loads" }), currentTx);
  });

  it("rejects a stale board snapshot before any position write", async () => {
    currentTx = txFor({
      boardRows: [
        { id: "load1", orderId: null, boardPosition: 2, driverId: null, pickupDate: null },
      ],
    });
    const res = await PATCH(patch({
      id: "load1",
      boardPositions: [{ id: "load1", position: 1 }],
      expectedBoardState: [
        { id: "load1", position: 1, driverId: null, pickupDay: null },
      ],
    }));
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ code: "BOARD_STALE" });
    expect(currentTx._boardUpdateMany).not.toHaveBeenCalled();
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("rejects an out-of-org driver before any load write", async () => {
    currentTx = txFor({ driver: null });
    const res = await PATCH(patch({ id: "load1", driverId: "other-org-driver" }));
    expect(res.status).toBe(404);
    expect(currentTx._update).not.toHaveBeenCalled();
  });
});

describe("PUT /api/loads — Paid state delegates to the canonical ledger", () => {
  it("posts a receipt when invoiceStatus transitions to Paid", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Invoiced", paidDate: null } });
    const res = await PUT(put({ id: "load1", financials: { invoiceStatus: "Paid", paidAmountCents: 1000 } }));
    expect(res.status).toBe(200);
    expect(paymentMocks.postPayment).toHaveBeenCalledWith(
      currentTx,
      "org1",
      expect.objectContaining({ financialsId: "fin1", amountCents: 100000, actorKind: "user" }),
    );
    const w = writtenFinancials(currentTx)!;
    expect("invoiceStatus" in w).toBe(false);
    expect("paidDate" in w).toBe(false);
  });

  it("refuses an amount overwrite when the row is already Paid", async () => {
    const existing = new Date("2026-06-15T00:00:00Z");
    currentTx = txFor({ fin: { invoiceStatus: "Paid", paidDate: existing } });
    const res = await PUT(put({ id: "load1", financials: { invoiceStatus: "Paid", paidAmountCents: 1000 } }));
    expect(res.status).toBe(409);
    expect(paymentMocks.postPayment).not.toHaveBeenCalled();
  });

  it("reverses active postings with an explicit reason when leaving Paid", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Paid", paidDate: new Date("2026-06-15") } });
    const res = await PUT(put({
      id: "load1",
      financials: { invoiceStatus: "Sent", paymentVoidReason: "Receipt was applied to the wrong invoice" },
    }));
    expect(res.status).toBe(200);
    expect(paymentMocks.reverseAll).toHaveBeenCalledWith(
      currentTx,
      "org1",
      expect.objectContaining({
        financialsId: "fin1",
        reason: "Receipt was applied to the wrong invoice",
        postedByUserId: "u1",
      }),
    );
    expect(writtenFinancials(currentTx)).toMatchObject({ paidDate: null });
  });

  it("ignores a client-supplied paidDate (schema drops it) — no paidDate written on a non-transition edit", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Invoiced", paidDate: null } });
    const res = await PUT(
      put({ id: "load1", financials: { invoiceStatus: "Invoiced", paidDate: "2020-01-01" } })
    );
    expect(res.status).toBe(200);
    const w = writtenFinancials(currentTx)!;
    expect("paidDate" in w).toBe(false);
  });
});

describe("PUT /api/loads — invoicedAt is stamped append-once on first billed transition", () => {
  it("stamps invoicedAt (and sentAt) when a Pending load flips to Sent", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Pending" } });
    const res = await PUT(put({ id: "load1", financials: { invoiceStatus: "Sent" } }));
    expect(res.status).toBe(200);
    const w = writtenFinancials(currentTx)!;
    expect(w.invoicedAt).toBeInstanceOf(Date);
    expect(w.sentAt).toBeInstanceOf(Date);
  });

  it("routes a Pending-to-Paid request through the ledger without a direct Paid stamp", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Pending" } });
    const res = await PUT(put({ id: "load1", financials: { invoiceStatus: "Paid", paidAmountCents: 1000 } }));
    expect(res.status).toBe(200);
    const w = writtenFinancials(currentTx)!;
    expect(w.invoicedAt).toBeInstanceOf(Date);
    expect("invoiceStatus" in w).toBe(false);
    expect("paidDate" in w).toBe(false);
    expect(paymentMocks.postPayment).toHaveBeenCalledOnce();
  });

  it("does NOT stamp on a billed→billed move (Invoiced → Sent, pre-backfill NULL row)", async () => {
    // A legacy row already in a billed state with a NULL invoicedAt belongs to
    // the backfill migration, not this handler — stamping here would record
    // "today" as the invoicing date of an old invoice.
    currentTx = txFor({ fin: { invoiceStatus: "Invoiced" } });
    const res = await PUT(put({ id: "load1", financials: { invoiceStatus: "Sent" } }));
    expect(res.status).toBe(200);
    const w = writtenFinancials(currentTx)!;
    expect("invoicedAt" in w).toBe(false);
  });

  it("does NOT re-stamp when invoicedAt is already set", async () => {
    const existing = new Date("2026-06-15T00:00:00Z");
    currentTx = txFor({ fin: { invoiceStatus: "Pending", invoicedAt: existing } });
    const res = await PUT(put({ id: "load1", financials: { invoiceStatus: "Sent" } }));
    expect(res.status).toBe(200);
    const w = writtenFinancials(currentTx)!;
    expect("invoicedAt" in w).toBe(false);
  });
});

describe("PUT /api/loads — P0-1 settled-load edit guard", () => {
  it("409s direct driver pay on a Trip-owned Load before any write", async () => {
    currentTx = txFor({ settledOnSettlementId: null });
    readActiveTripOwnerMock.mockResolvedValueOnce({ tripId: "trip_1", tripNumber: "TRIP-000001" });
    const res = await PUT(put({ id: "load1", financials: { driverPay: 700 } }));
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      code: "LOAD_TRIP_OWNED",
      error: expect.stringContaining("TRIP-000001"),
    });
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("409s a gross-rate edit on a load settled on a statement", async () => {
    currentTx = txFor({ settledOnSettlementId: "stmt_42" });
    const res = await PUT(put({ id: "load1", financials: { grossRate: 2000 } }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain("stmt_42");
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("ALLOWS a canonical payment post on a settled load (AR continues after settlement)", async () => {
    currentTx = txFor({ settledOnSettlementId: "stmt_42", fin: { invoiceStatus: "Invoiced", paidDate: null } });
    // AR-agent substrate: a Paid transition now requires the amount received; the
    // paidAmountCents write is an AR-side field, still allowed on a settled load.
    const res = await PUT(put({ id: "load1", financials: { invoiceStatus: "Paid", paidAmountCents: 1000 } }));
    expect(res.status).toBe(200);
    expect(currentTx._update).toHaveBeenCalled();
    expect(paymentMocks.postPayment).toHaveBeenCalledOnce();
  });

  it("409s when the settled signal is a kind='load' SettlementLine (no stamp yet)", async () => {
    currentTx = txFor({ settledOnSettlementId: null, settledLineCount: 1 });
    const res = await PUT(put({ id: "load1", financials: { grossRate: 2000 } }));
    expect(res.status).toBe(409);
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("409s when the load belongs to a Trip already stamped to payroll", async () => {
    currentTx = txFor({ settledTripMembershipCount: 1 });
    const res = await PUT(put({ id: "load1", financials: { grossRate: 2000 } }));
    expect(res.status).toBe(409);
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("ALLOWS a non-money edit (status only) on a settled load", async () => {
    currentTx = txFor({ settledOnSettlementId: "stmt_42" });
    const res = await PUT(put({ id: "load1", status: "Delivered" }));
    expect(res.status).toBe(200);
    expect(currentTx._update).toHaveBeenCalled();
  });

  it("ALLOWS a money edit on an UNSETTLED load", async () => {
    currentTx = txFor({ settledOnSettlementId: null, settledLineCount: 0 });
    const res = await PUT(put({ id: "load1", financials: { grossRate: 2000 } }));
    expect(res.status).toBe(200);
    expect(currentTx._update).toHaveBeenCalled();
  });

  it("seals and recomputes a gross edit when the invoice has active ledger rows", async () => {
    currentTx = txFor({
      activePaymentCount: 1,
      fin: {
        grossRate: 100_000,
        invoiceStatus: "Paid",
        paidAmountCents: 100_000,
        writeOffCents: 0,
        paidDate: new Date("2026-08-31T00:00:00.000Z"),
      },
    });

    const res = await PUT(put({ id: "load1", financials: { grossRate: 2000 } }));

    expect(res.status).toBe(200);
    expect(paymentMocks.authorizeCanonicalPaymentWriteTx).toHaveBeenCalledOnce();
    expect(paymentMocks.recomputePaid).toHaveBeenCalledWith(currentTx, "org1", "fin1");
  });

  it("403s a dispatcher reprice that could change Paid/open state", async () => {
    session.role = "dispatcher";
    currentTx = txFor({
      activePaymentCount: 1,
      fin: {
        grossRate: 100_000,
        invoiceStatus: "Sent",
        paidAmountCents: 50_000,
        writeOffCents: 0,
        paidDate: null,
      },
    });

    const res = await PUT(put({ id: "load1", financials: { grossRate: 500 } }));

    expect(res.status).toBe(403);
    expect(currentTx._update).not.toHaveBeenCalled();
    expect(paymentMocks.authorizeCanonicalPaymentWriteTx).not.toHaveBeenCalled();
    expect(paymentMocks.recomputePaid).not.toHaveBeenCalled();
  });
});

/**
 * FIX 2 (live data): prod carries Sent rows with a STALE non-null paidDate
 * (un-pay corrections made before the leavingPaid clear existed). The old
 * becomingPaid conflated the transition with `!paidDate`, so on those rows a
 * legit mark-Paid-with-amount fell to the drive-by branch (spurious 400) and one
 * without an amount flipped Paid with no requirement. becomingPaid is now the
 * TRANSITION only; the paidDate stamp keeps its own only-if-null guard.
 */
describe("PUT /api/loads — FIX 2: stale paidDate on a non-Paid row never mis-routes mark-Paid", () => {
  it("mark-Paid WITH an amount succeeds on a Sent row carrying a stale paidDate", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Sent", paidDate: new Date("2026-05-01"), grossRate: 100000 } });
    const res = await PUT(put({ id: "load1", financials: { invoiceStatus: "Paid", paidAmountCents: 1000 } }));
    expect(res.status).toBe(200);
    expect(paymentMocks.postPayment).toHaveBeenCalledWith(
      currentTx,
      "org1",
      expect.objectContaining({ amountCents: 100000 }),
    );
  });

  it("mark-Paid WITHOUT an amount still 400s on a stale-paidDate Sent row (requirement rides the transition)", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Sent", paidDate: new Date("2026-05-01") } });
    const res = await PUT(put({ id: "load1", financials: { invoiceStatus: "Paid" } }));
    expect(res.status).toBe(400);
    expect(currentTx._update).not.toHaveBeenCalled();
  });
});

describe("POST /api/loads — creation boundary characterization", () => {
  const base = { customerName: "Broker", origin: "A", destination: "B", paymentTerms: "Net 30" };

  it.each([
    ["missing", { origin: "A", destination: "B" }],
    ["blank", { customerName: "   ", origin: "A", destination: "B" }],
  ])("rejects a %s customer/broker name before opening a transaction", async (_case, body) => {
    currentTx = txFor({});

    const res = await POST(post(body));

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Customer/broker name is required" });
    expect(withOrgMock).not.toHaveBeenCalled();
    expect(resolveCustomerIdMock).not.toHaveBeenCalled();
    expect(currentTx._create).not.toHaveBeenCalled();
  });

  it("rejects a blocked broker before email enrichment and creates nothing", async () => {
    currentTx = txFor({
      customer: { id: "cus-blocked", status: "Blocked", email: null },
    });

    const res = await POST(post({ ...base, brokerEmail: "ap@blocked.example" }));

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toEqual({
      error: "This broker is blocked. Unblock them in Contact Book to book loads.",
    });
    expect(currentTx.customer.findUnique).toHaveBeenCalledWith({
      where: { orgId_name: { orgId: "org1", name: "Broker" } },
      select: { status: true },
    });
    expect(resolveCustomerIdMock).not.toHaveBeenCalled();
    expect(currentTx._create).not.toHaveBeenCalled();
    expect(logActionMock).not.toHaveBeenCalled();
    expect(notifyDriverAssignedMock).not.toHaveBeenCalled();
  });

  it("rolls back when the resolver observes a concurrently blocked broker", async () => {
    currentTx = txFor({});
    resolveCustomerIdMock.mockResolvedValueOnce({
      id: "cus-blocked",
      status: "Blocked",
    });

    const res = await POST(post({ ...base, brokerEmail: "ap@blocked.example" }));

    expect(res.status).toBe(409);
    expect(resolveCustomerIdMock).toHaveBeenCalledWith(
      "org1",
      "Broker",
      currentTx,
      "ap@blocked.example"
    );
    expect(currentTx._create).not.toHaveBeenCalled();
    expect(logActionMock).not.toHaveBeenCalled();
    expect(notifyDriverAssignedMock).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid", "missing-driver"],
    ["cross-org", "other-org-driver"],
  ])("404s a requested %s driver instead of creating an unassigned load", async (_case, driverId) => {
    currentTx = txFor({ driver: null });

    const res = await POST(post({ ...base, driverId }));

    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: "Driver not found" });
    expect(currentTx.driver.findFirst).toHaveBeenCalledWith({
      where: { id: driverId, orgId: "org1", status: "Active" },
    });
    expect(currentTx.customer.findUnique).not.toHaveBeenCalled();
    expect(resolveCustomerIdMock).not.toHaveBeenCalled();
    expect(currentTx._create).not.toHaveBeenCalled();
    expect(logActionMock).not.toHaveBeenCalled();
    expect(notifyDriverAssignedMock).not.toHaveBeenCalled();
  });

  it("notifies an assigned driver only after the creation transaction resolves", async () => {
    currentTx = txFor({ driver: { id: "driver1", marginPercent: 0 } });
    withOrgMock.mockImplementationOnce(
      async (_orgId: string, fn: (tx: ReturnType<typeof txFor>) => Promise<unknown>) => {
        const created = await fn(currentTx);
        expect(currentTx._create).toHaveBeenCalledTimes(1);
        expect(notifyDriverAssignedMock).not.toHaveBeenCalled();
        return created;
      }
    );

    const res = await POST(post({ ...base, driverId: "driver1" }));

    expect(res.status).toBe(200);
    const createdId = currentTx._create.mock.calls[0][0].data.id;
    expect(notifyDriverAssignedMock).toHaveBeenCalledTimes(1);
    expect(notifyDriverAssignedMock).toHaveBeenCalledWith(
      "org1",
      "driver1",
      expect.objectContaining({ id: createdId, driverId: "driver1" })
    );
  });

  it.each([
    ["loadNumber", "That load number is already used in your organization. Use a different one."],
    ["invoiceNumber", "That invoice number is already used in your organization. Use a different one."],
    ["contentHash", "This exact document was already uploaded — that load is already in your ledger."],
  ])("maps a Prisma P2002 on %s to a specific 409", async (field, message) => {
    currentTx = txFor({});
    currentTx._create.mockRejectedValueOnce(
      Object.assign(new Error("Unique constraint failed"), {
        code: "P2002",
        meta: { target: ["orgId", field] },
      })
    );

    const res = await POST(post(base));

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toEqual({ error: message });
    expect(notifyDriverAssignedMock).not.toHaveBeenCalled();
  });
});

/**
 * FIX 3 (C-2 forward-risk): POST /api/loads could mint a load ALREADY Paid/Sent
 * with no amount requirement, no lifecycle stamps, and no dueDate — bypassing
 * every transition guard the PUT enforces. Creation now applies the SAME
 * semantics: billed → invoicedAt; Sent → +sentAt; Paid → require amount +
 * paidDate + paidAmountCents; billed with no dueDate → derive from terms.
 */
describe("POST /api/loads — FIX 3: creating a load directly in a billed state", () => {
  const base = { customerName: "Broker", origin: "A", destination: "B", paymentTerms: "Net 30" };

  it("400s a create-as-Paid with NO amount (same rule + message as PUT)", async () => {
    currentTx = txFor({});
    const res = await POST(post({ ...base, financials: { invoiceStatus: "Paid", grossRate: 2000 } }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/amount received/i);
    expect(currentTx._create).not.toHaveBeenCalled();
  });

  it("400s a create-as-Paid with an EMPTY-STRING amount (\"\" is absent, never $0)", async () => {
    currentTx = txFor({});
    const res = await POST(post({ ...base, financials: { invoiceStatus: "Paid", grossRate: 2000, paidAmountCents: "" } }));
    expect(res.status).toBe(400);
    expect(currentTx._create).not.toHaveBeenCalled();
  });

  it("403s a dispatcher create-as-Paid before any load or receipt write", async () => {
    session.role = "dispatcher";
    currentTx = txFor({});

    const res = await POST(
      post({
        ...base,
        financials: { invoiceStatus: "Paid", grossRate: 2000, paidAmountCents: 1850.5 },
      })
    );

    expect(res.status).toBe(403);
    expect(currentTx._create).not.toHaveBeenCalled();
    expect(paymentMocks.postPayment).not.toHaveBeenCalled();
  });

  it("503s create-as-Paid while the database cutover gate is disabled", async () => {
    currentTx = txFor({});
    paymentMocks.postPayment.mockRejectedValueOnce(new PostPaymentError(
      "cutover_pending",
      "Payment posting is briefly paused while the ledger cutover finishes",
    ));

    const res = await POST(post({
      ...base,
      financials: { invoiceStatus: "Paid", grossRate: 2000, paidAmountCents: 1850.5 },
    }));

    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("30");
    await expect(res.json()).resolves.toMatchObject({ reason: "cutover_pending" });
  });

  it("create-as-Paid starts billed, then delegates the receipt so recompute owns Paid + paidDate", async () => {
    currentTx = txFor({});
    const res = await POST(
      post({ ...base, financials: { invoiceStatus: "Paid", grossRate: 2000, paidAmountCents: 1850.5 } })
    );
    expect(res.status).toBe(200);
    const fin = createdFinancials(currentTx)!;
    expect(fin.invoiceStatus).toBe("Invoiced");
    expect("paidAmountCents" in fin).toBe(false);
    expect("paidDate" in fin).toBe(false);
    expect(fin.invoicedAt).toBeInstanceOf(Date);
    expect(fin.dueDate).toBeInstanceOf(Date); // derived from Net 30 — ageable
    expect("sentAt" in fin).toBe(false); // Paid ≠ Sent — no sent stamp
    expect(paymentMocks.postPayment).toHaveBeenCalledWith(
      currentTx,
      "org1",
      expect.objectContaining({ financialsId: "newfin", amountCents: 185050, method: "unknown" }),
    );
  });

  it("create-as-Sent stamps invoicedAt + sentAt and derives a dueDate from terms", async () => {
    currentTx = txFor({});
    const res = await POST(post({ ...base, financials: { invoiceStatus: "Sent", grossRate: 1000 } }));
    expect(res.status).toBe(200);
    const fin = createdFinancials(currentTx)!;
    expect(fin.invoiceStatus).toBe("Sent");
    expect(fin.invoicedAt).toBeInstanceOf(Date);
    expect(fin.sentAt).toBeInstanceOf(Date);
    expect(fin.dueDate).toBeInstanceOf(Date);
    expect("paidDate" in fin).toBe(false);
    expect("paidAmountCents" in fin).toBe(false);
  });

  it("create-as-Pending is UNTOUCHED — no stamps, no derived dueDate, no amount requirement", async () => {
    currentTx = txFor({});
    const res = await POST(post({ ...base, financials: { grossRate: 1000 } }));
    expect(res.status).toBe(200);
    const fin = createdFinancials(currentTx)!;
    expect(fin.invoiceStatus).toBe("Pending");
    expect(fin.dueDate).toBeUndefined();
    expect("invoicedAt" in fin).toBe(false);
    expect("sentAt" in fin).toBe(false);
    expect("paidDate" in fin).toBe(false);
    expect("paidAmountCents" in fin).toBe(false);
  });
});

/**
 * AR-agent substrate (2e): an invoice the AR agent chases must have a dueDate to
 * age against. A row flipped straight into a billed state (Pending → Sent) WITHOUT
 * being marked Delivered and WITHOUT createInvoice would previously land with
 * dueDate NULL — un-ageable. This pins the derive-from-terms fallback + that an
 * explicit incoming dueDate still wins.
 */
describe("PUT /api/loads — dueDate is guaranteed on a billed transition", () => {
  it("derives a dueDate from payment terms when a Pending load flips to Sent with no dueDate", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Pending", dueDate: null } });
    const res = await PUT(put({ id: "load1", financials: { invoiceStatus: "Sent" } }));
    expect(res.status).toBe(200);
    const w = writtenFinancials(currentTx)!;
    // Net 30 (the currentLoad's terms) off "now" → a real future Date, not null.
    expect(w.dueDate).toBeInstanceOf(Date);
  });

  it("does NOT override an explicit incoming dueDate on the billed transition", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Pending", dueDate: null } });
    const res = await PUT(
      put({ id: "load1", financials: { invoiceStatus: "Sent", dueDate: "2026-09-01" } })
    );
    expect(res.status).toBe(200);
    const w = writtenFinancials(currentTx)!;
    expect(w.dueDate).toBeInstanceOf(Date);
    expect((w.dueDate as Date).toISOString().slice(0, 10)).toBe("2026-09-01");
  });

  it("leaves an existing dueDate untouched on a billed→billed move", async () => {
    const existing = new Date("2026-08-15T00:00:00Z");
    currentTx = txFor({ fin: { invoiceStatus: "Invoiced", dueDate: existing } });
    const res = await PUT(put({ id: "load1", financials: { invoiceStatus: "Sent" } }));
    expect(res.status).toBe(200);
    const w = writtenFinancials(currentTx)!;
    // Not becomingBilled (already billed) → no derive; dueDate resolves to undefined
    // (unchanged), so the stored 2026-08-15 is left alone.
    expect(w.dueDate).toBeUndefined();
  });
});

/**
 * Lost-load fix (#31579-66768): a dispatcher's blank/garbage pickup date used to
 * be silently DROPPED by this route, saving the load with no pickupDate at all —
 * invisible on the Week Board's default view (`if (!l.pickupDate) continue`). A
 * PROVIDED-but-unparseable pickupDate must now 400 instead of silently vanishing.
 * Two independent guards cover this (schema via dateStringOrEmpty, AND a defensive
 * re-check in the handler before the tx even opens) — these tests pin the
 * observable behavior at the route boundary, not which guard fired.
 */
describe("PUT /api/loads — pickupDate never silently dropped", () => {
  it("validates the resulting schedule when delivery is explicitly cleared", async () => {
    currentTx = txFor({ status: "Pending", deliveryDate: new Date("2026-09-19T00:00:00Z") });
    const res = await PUT(put({ id: "load1", pickupDate: "2026-09-20", deliveryDate: null }));
    expect(res.status).toBe(200);
    expect(currentTx._update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ deliveryDate: null }) }));
  });
  it("400s a garbage pickupDate instead of silently saving with none", async () => {
    currentTx = txFor({});
    const res = await PUT(put({ id: "load1", pickupDate: "not-a-date" }));
    expect(res.status).toBe(400);
    // The load was never touched — no partial/garbage write.
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("accepts a valid pickupDate and writes it", async () => {
    currentTx = txFor({ status: "Pending", deliveryDate: null });
    const res = await PUT(put({ id: "load1", pickupDate: "2026-07-10" }));
    expect(res.status).toBe(200);
    const call = currentTx._update.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(call.data.pickupDate).toBeInstanceOf(Date);
  });

  it("rejects a partial pickup edit that moves it after the stored delivery day", async () => {
    currentTx = txFor({ deliveryDate: new Date("2026-07-01") });
    const res = await PUT(put({ id: "load1", pickupDate: "2026-07-10" }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_LOAD_SCHEDULE");
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("an ABSENT pickupDate stays legal (bot/OCR paths never send one on a partial PUT)", async () => {
    currentTx = txFor({});
    const res = await PUT(put({ id: "load1", status: "InTransit" }));
    expect(res.status).toBe(200);
    expect(currentTx._update).toHaveBeenCalled();
  });
});

describe("PUT /api/loads — create-only aliases never reach Prisma", () => {
  it.each(["loadId", "grossRate", "invoiceStatus", "vehicleRemovalReason", "contentHash"])(
    "400s %s before opening a write transaction",
    async (field) => {
      currentTx = txFor({});
      const res = await PUT(put({ id: "load1", [field]: "legacy-value" }));
      expect(res.status).toBe(400);
      expect(currentTx._update).not.toHaveBeenCalled();
    }
  );
});

/**
 * OWNER RULE (locked) — adversarial FIX A: a COD load may only hold invoiceStatus
 * "Pending" or "Paid". Billed-unpaid (Invoiced|Sent|Overdue) means "a receivable
 * is being chased" — a contradiction for cash collected at delivery, and the root
 * class behind the AR/QBO leak majors (every downstream consumer keys on those
 * statuses). Both write boundaries enforce it: POST 400s pre-tx, PUT aborts via
 * tx sentinel. COD also never gains invoicedAt/sentAt stamps.
 */
describe("POST /api/loads — FIX A: COD cross-field status guard", () => {
  const base = { customerName: "Broker", origin: "A", destination: "B", paymentTerms: "Net 30" };

  it("400s creating a COD load with invoiceStatus Sent (billed-unpaid is not a COD state)", async () => {
    currentTx = txFor({});
    const res = await POST(post({ ...base, paymentMethod: "COD", financials: { invoiceStatus: "Sent", grossRate: 1000 } }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/cannot enter the invoice lifecycle/);
    expect(currentTx._create).not.toHaveBeenCalled();
  });

  it("400s creating a COD load with invoiceStatus Invoiced too", async () => {
    currentTx = txFor({});
    const res = await POST(post({ ...base, paymentMethod: "COD", financials: { invoiceStatus: "Invoiced", grossRate: 1000 } }));
    expect(res.status).toBe(400);
    expect(currentTx._create).not.toHaveBeenCalled();
  });

  it("create-as-Paid COD starts Pending and delegates cash so recompute owns the paidDate", async () => {
    currentTx = txFor({});
    const res = await POST(
      post({ ...base, paymentMethod: "COD", financials: { invoiceStatus: "Paid", grossRate: 2000, paidAmountCents: 2000 } })
    );
    expect(res.status).toBe(200);
    const fin = createdFinancials(currentTx)!;
    expect(fin.invoiceStatus).toBe("Pending");
    expect("paidDate" in fin).toBe(false);
    expect("invoicedAt" in fin).toBe(false);          // never invoiced — no stamp
    expect(fin.dueDate).toBeUndefined();              // never ageable
    expect(paymentMocks.postPayment).toHaveBeenCalledWith(
      currentTx,
      "org1",
      expect.objectContaining({ financialsId: "newfin", amountCents: 200000, method: "cod" }),
    );
  });

  it("BILL create-as-Sent is unaffected by the guard (invoicedAt+sentAt+dueDate as before)", async () => {
    currentTx = txFor({});
    const res = await POST(post({ ...base, paymentMethod: "BILL", financials: { invoiceStatus: "Sent", grossRate: 1000 } }));
    expect(res.status).toBe(200);
    const fin = createdFinancials(currentTx)!;
    expect(fin.invoicedAt).toBeInstanceOf(Date);
    expect(fin.dueDate).toBeInstanceOf(Date);
  });
});

describe("PUT /api/loads — FIX A: COD cross-field status guard (tx sentinels)", () => {
  it("400s setting invoiceStatus Sent on a stored-COD load — tx aborted, nothing written", async () => {
    currentTx = txFor({ status: "Pending", paymentMethod: "COD", fin: { invoiceStatus: "Pending" } });
    const res = await PUT(put({ id: "load1", financials: { invoiceStatus: "Sent" } }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/cannot enter the invoice lifecycle/);
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("400s sending method COD + status Sent in ONE PUT (incoming method makes it effectively COD)", async () => {
    currentTx = txFor({ status: "Pending", fin: { invoiceStatus: "Pending" } }); // stored BILL
    const res = await PUT(put({ id: "load1", paymentMethod: "COD", financials: { invoiceStatus: "Sent" } }));
    expect(res.status).toBe(400);
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("400s flipping method to COD while the row's invoice is billed-unpaid (mid-chase receivable)", async () => {
    currentTx = txFor({ status: "Pending", fin: { invoiceStatus: "Sent" } }); // stored BILL, open invoice
    const res = await PUT(put({ id: "load1", paymentMethod: "COD" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/clear the invoice status before selecting driver collection/);
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("allows COD + Paid before work, but freezes the collection method after delivery", async () => {
    currentTx = txFor({ fin: { invoiceStatus: "Sent" } });
    const frozen = await PUT(put({ id: "load1", paymentMethod: "COD", financials: { invoiceStatus: "Paid", paidAmountCents: 500 } }));
    expect(frozen.status).toBe(409);
    expect(currentTx._update).not.toHaveBeenCalled();
    currentTx = txFor({ status: "Pending", fin: { invoiceStatus: "Sent" } });
    const res = await PUT(put({ id: "load1", paymentMethod: "COD", financials: { invoiceStatus: "Paid", paidAmountCents: 500 } }));
    expect(res.status).toBe(200);
  });

  it("a COD Pending → Paid transition delegates cash and never writes billed fields directly", async () => {
    currentTx = txFor({ status: "Pending", paymentMethod: "COD", fin: { invoiceStatus: "Pending" } });
    const res = await PUT(put({ id: "load1", financials: { invoiceStatus: "Paid", paidAmountCents: 500 } }));
    expect(res.status).toBe(200);
    const fin = writtenFinancials(currentTx)!;
    expect("paidDate" in fin).toBe(false);
    expect("invoicedAt" in fin).toBe(false); // COD is never invoiced (FIX A stamp guard)
    expect(fin.dueDate).toBeUndefined();     // never ageable
    expect(paymentMocks.postPayment).toHaveBeenCalledWith(
      currentTx,
      "org1",
      expect.objectContaining({ amountCents: 50000, method: "cod" }),
    );
  });
});

/**
 * Adversarial FIX C — the COD→BILL flip. INVARIANT: a billed-unpaid BILL row must
 * never sit with NULL dueDate (the Overdue cron's `dueDate < today` never matches
 * NULL; the AR agent's proposer returns null on a null dueDate — the receivable
 * would be invisible to the whole collection machine). becomingBilled is false on
 * an already-billed row, so the flip needs its own derive trigger.
 */
describe("PUT /api/loads — FIX C: COD→BILL flip derives the missing dueDate", () => {
  it("method-only flip on a billed-unpaid NULL-dueDate row derives dueDate (rides the no-financials fallback branch)", async () => {
    currentTx = txFor({ status: "Pending", paymentMethod: "COD", fin: { invoiceStatus: "Sent", dueDate: null } });
    const res = await PUT(put({ id: "load1", paymentMethod: "BILL" }));
    expect(res.status).toBe(200);
    const fin = writtenFinancials(currentTx)!;
    expect(fin.dueDate).toBeInstanceOf(Date); // now + Net 30 — ageable again
  });

  it("an EXPLICIT incoming dueDate wins over the flip derive", async () => {
    currentTx = txFor({ status: "Pending", paymentMethod: "COD", fin: { invoiceStatus: "Sent", dueDate: null } });
    const res = await PUT(put({ id: "load1", paymentMethod: "BILL", financials: { dueDate: "2026-08-15" } }));
    expect(res.status).toBe(200);
    const fin = writtenFinancials(currentTx)!;
    expect((fin.dueDate as Date).toISOString()).toMatch(/^2026-08-15/);
  });

  it("no derive when the row already HAS a dueDate (nothing to fill)", async () => {
    currentTx = txFor({ status: "Pending", paymentMethod: "COD", fin: { invoiceStatus: "Sent", dueDate: new Date("2026-07-20T00:00:00Z") } });
    const res = await PUT(put({ id: "load1", paymentMethod: "BILL" }));
    expect(res.status).toBe(200);
    expect(writtenFinancials(currentTx)).toBeNull(); // no financials write at all
  });

  it("no derive when the flipped row is Pending (not billed-unpaid — nothing is being chased)", async () => {
    currentTx = txFor({ status: "Pending", paymentMethod: "COD", fin: { invoiceStatus: "Pending", dueDate: null } });
    const res = await PUT(put({ id: "load1", paymentMethod: "BILL" }));
    expect(res.status).toBe(200);
    expect(writtenFinancials(currentTx)).toBeNull();
  });
});
