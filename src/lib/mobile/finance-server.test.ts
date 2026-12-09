import { beforeEach, describe, expect, it, vi } from "vitest";

const withOrg = vi.fn();
vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => withOrg(...args),
}));

import {
  readMobileFinanceSummary,
  readMobileLoadFinance,
  readMobileReceivables,
} from "./finance-server";

const NOW = new Date("2026-07-30T12:00:00.000Z");

function loadRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "load-1",
    loadNumber: "L-1001",
    paymentMethod: "BILL",
    customer: { name: "Acme Brokerage" },
    financials: {
      grossRate: 150_000,
      driverPay: 120_000,
      netProfit: 30_000,
      paidAmountCents: null,
      invoiceStatus: "Sent",
      invoiceNumber: "INV-1",
      dueDate: new Date("2026-08-15T00:00:00.000Z"),
      paidDate: null,
      paymentReference: null,
    },
    compensation: null,
    tripLoads: [],
    ...overrides,
  };
}

/** withOrg(orgId, cb) → cb(tx); each test scripts what the tx returns. */
function scriptTx(results: unknown[]) {
  let call = 0;
  withOrg.mockImplementation((_orgId: string, cb: (tx: unknown) => unknown) => {
    const result = results[Math.min(call, results.length - 1)];
    call += 1;
    return cb({
      load: {
        findMany: vi.fn().mockResolvedValue(result),
        findFirst: vi.fn().mockResolvedValue(result),
      },
      financials: { findMany: vi.fn().mockResolvedValue(result) },
    });
  });
}

beforeEach(() => vi.clearAllMocks());

describe("readMobileReceivables", () => {
  it("excludes COP and COD at the query level — cash at delivery is not a receivable", async () => {
    const captured: Record<string, unknown>[] = [];
    withOrg.mockImplementation((_orgId: string, cb: (tx: unknown) => unknown) =>
      cb({
        load: {
          findMany: vi.fn().mockImplementation((args: Record<string, unknown>) => {
            captured.push(args);
            return Promise.resolve([]);
          }),
        },
      })
    );

    await readMobileReceivables("org-1", NOW);

    expect(captured[0].where).toMatchObject({
      paymentMethod: { notIn: ["COP", "COD"] },
      status: { not: "Cancelled" },
    });
  });

  it("keeps a null paidAmountCents as null — UNKNOWN is not zero", async () => {
    scriptTx([[loadRow()]]);

    const { receivables } = await readMobileReceivables("org-1", NOW);

    expect(receivables[0].paidCents).toBeNull();
  });

  it("preserves a stored zero, a different fact from unknown", async () => {
    scriptTx([
      [loadRow({ financials: { ...loadRow().financials, paidAmountCents: 0 } })],
    ]);

    const { receivables } = await readMobileReceivables("org-1", NOW);

    expect(receivables[0].paidCents).toBe(0);
  });

  it("emits a day-grain due date, never a Date", async () => {
    scriptTx([[loadRow()]]);

    const { receivables } = await readMobileReceivables("org-1", NOW);

    expect(receivables[0].dueDay).toBe("2026-08-15");
  });

  it("measures overdue against the SERVER clock", async () => {
    scriptTx([
      [
        loadRow({
          financials: {
            ...loadRow().financials,
            dueDate: new Date("2026-07-20T00:00:00.000Z"),
          },
        }),
      ],
    ]);

    const { receivables } = await readMobileReceivables("org-1", NOW);

    expect(receivables[0].daysOverdue).toBe(10);
  });

  it("treats due-today as NOT overdue, matching billing-cron", async () => {
    scriptTx([
      [
        loadRow({
          financials: {
            ...loadRow().financials,
            dueDate: new Date("2026-07-30T00:00:00.000Z"),
          },
        }),
      ],
    ]);

    const { receivables } = await readMobileReceivables("org-1", NOW);

    expect(receivables[0].daysOverdue).toBe(0);
  });

  it("reports truncation rather than presenting a window as the whole book", async () => {
    const rows = Array.from({ length: 201 }, (_, i) => loadRow({ id: `load-${i}` }));
    scriptTx([rows]);

    const { receivables, truncated } = await readMobileReceivables("org-1", NOW);

    expect(receivables).toHaveLength(200);
    expect(truncated).toBe(true);
  });
});

describe("readMobileFinanceSummary", () => {
  it("counts only genuinely overdue rows in the overdue figures", async () => {
    const rows = [
      loadRow({
        id: "a",
        financials: {
          ...loadRow().financials,
          dueDate: new Date("2026-07-20T00:00:00.000Z"),
        },
      }),
      loadRow({ id: "b" }),
    ];
    // First withOrg call = receivables; second = paid-this-period.
    let call = 0;
    withOrg.mockImplementation((_orgId: string, cb: (tx: unknown) => unknown) => {
      const isFirst = call === 0;
      call += 1;
      return cb({
        load: { findMany: vi.fn().mockResolvedValue(isFirst ? rows : []) },
        financials: { findMany: vi.fn().mockResolvedValue([]) },
      });
    });

    const summary = await readMobileFinanceSummary("org-1", NOW);

    expect(summary.openCount).toBe(2);
    expect(summary.overdueCount).toBe(1);
    expect(summary.overdueCents).toBe(150_000);
    expect(summary.openReceivableCents).toBe(300_000);
  });

  it("sums only MEASURED paid amounts, never fabricating a gross", async () => {
    let call = 0;
    withOrg.mockImplementation((_orgId: string, cb: (tx: unknown) => unknown) => {
      const isFirst = call === 0;
      call += 1;
      return cb({
        load: { findMany: vi.fn().mockResolvedValue([]) },
        financials: {
          findMany: vi.fn().mockImplementation((args: Record<string, unknown>) => {
            // The query itself must exclude unmeasured rows.
            expect(args.where).toMatchObject({ paidAmountCents: { not: null } });
            return Promise.resolve(isFirst ? [] : [{ paidAmountCents: 75_000 }]);
          }),
        },
      });
    });

    const summary = await readMobileFinanceSummary("org-1", NOW);

    expect(summary.paidThisPeriodCents).toBe(75_000);
  });
});

describe("readMobileLoadFinance", () => {
  it("refuses mark-paid on a COD load even for a money manager", async () => {
    scriptTx([loadRow({ paymentMethod: "COD" })]);

    const result = await readMobileLoadFinance("org-1", "load-1", {
      canManageMoney: true,
    });

    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.finance.canMarkPaid).toBe(false);
      expect(result.finance.markPaidBlockedReason).toBe("cod");
      // COD cash due is DERIVED from the gross; no stored column exists.
      expect(result.finance.codAmountCents).toBe(150_000);
    }
  });

  it("refuses mark-paid on an unbilled load", async () => {
    scriptTx([
      loadRow({
        financials: {
          ...loadRow().financials,
          invoiceNumber: null,
          invoiceStatus: "Pending",
        },
      }),
    ]);

    const result = await readMobileLoadFinance("org-1", "load-1", {
      canManageMoney: true,
    });

    if (result.status === "ok") {
      expect(result.finance.canMarkPaid).toBe(false);
      expect(result.finance.markPaidBlockedReason).toBe("unbilled");
    }
  });

  it("allows mark-paid on a billed, unpaid, non-COD load", async () => {
    scriptTx([loadRow()]);

    const result = await readMobileLoadFinance("org-1", "load-1", {
      canManageMoney: true,
    });

    if (result.status === "ok") {
      expect(result.finance.canMarkPaid).toBe(true);
      expect(result.finance.markPaidBlockedReason).toBeNull();
      expect(result.finance.codAmountCents).toBeNull();
    }
  });

  it("withholds the action from an actor without money.manage, and blames no load property", async () => {
    scriptTx([loadRow()]);

    const result = await readMobileLoadFinance("org-1", "load-1", {
      canManageMoney: false,
    });

    if (result.status === "ok") {
      expect(result.finance.canMarkPaid).toBe(false);
      // A capability gap is not a fact about the load, so no reason is claimed.
      expect(result.finance.markPaidBlockedReason).toBeNull();
    }
  });

  it("reports not_found for a load outside the org", async () => {
    scriptTx([null]);

    const result = await readMobileLoadFinance("org-1", "missing", {
      canManageMoney: true,
    });

    expect(result.status).toBe("not_found");
  });

  it("returns Trip scope and never repeats per-load driver pay or contribution", async () => {
    scriptTx([
      loadRow({
        tripLoads: [
          { trip: { id: "trip-1", tripNumber: "TRIP-000001" } },
        ],
      }),
    ]);

    const result = await readMobileLoadFinance("org-1", "load-1", {
      canManageMoney: true,
    });
    if (result.status !== "ok") throw new Error("expected ok");

    expect(result.finance).toMatchObject({
      executionScope: "trip",
      tripId: "trip-1",
      tripNumber: "TRIP-000001",
      grossCents: 150_000,
      driverPayCents: null,
      netCents: null,
    });
  });

  it("keeps absent money unknown instead of fabricating zero", async () => {
    scriptTx([loadRow({ financials: null, compensation: null })]);

    const result = await readMobileLoadFinance("org-1", "load-1", {
      canManageMoney: true,
    });
    if (result.status !== "ok") throw new Error("expected ok");
    expect(result.finance.grossCents).toBeNull();
    expect(result.finance.driverPayCents).toBeNull();
    expect(result.finance.netCents).toBeNull();
  });
});
