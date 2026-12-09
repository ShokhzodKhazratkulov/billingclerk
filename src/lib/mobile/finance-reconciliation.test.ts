/**
 * Phase 7 slice 5 — the reconciliation gate.
 *
 * Proves that a completed load produces a traceable invoice and settlement, and
 * that EVERY cent the native surfaces display reconciles to the server records
 * they claim to project. These are contract tests over the projection layer:
 * they pin the invariants that make mobile money trustworthy, independent of
 * how any one screen renders them.
 *
 * The rule under test is "mobile never assembles money". Each assertion below
 * fails if a projection starts computing rather than copying.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const withOrg = vi.fn();
vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => withOrg(...args),
}));

import { operationalMoney } from "@/lib/load-money";
import { toMobileSettlementStatement } from "./settlement-contract";
import { readMobileLoadFinance, readMobileReceivables } from "./finance-server";
import type { StatementVM } from "@/lib/statement";

const NOW = new Date("2026-07-30T12:00:00.000Z");

/** One delivered load: $1,500.00 gross, $1,200.00 driver pay, $300.00 net. */
const GROSS = 150_000;
const DRIVER_PAY = 120_000;
const NET = 30_000;

function deliveredLoad(overrides: Record<string, unknown> = {}) {
  return {
    id: "load-1",
    loadNumber: "L-1001",
    paymentMethod: "BILL",
    customer: { name: "Acme Brokerage" },
    financials: {
      grossRate: GROSS,
      driverPay: DRIVER_PAY,
      netProfit: NET,
      paidAmountCents: null,
      invoiceStatus: "Sent",
      invoiceNumber: "INV-2026-001",
      dueDate: new Date("2026-08-15T00:00:00.000Z"),
      paidDate: null,
      paymentReference: null,
    },
    compensation: null,
    tripLoads: [],
    ...overrides,
  };
}

function scriptSingle(row: unknown) {
  withOrg.mockImplementation((_orgId: string, cb: (tx: unknown) => unknown) =>
    cb({
      load: {
        findFirst: vi.fn().mockResolvedValue(row),
        findMany: vi.fn().mockResolvedValue(row === null ? [] : [row]),
      },
      financials: { findMany: vi.fn().mockResolvedValue([]) },
    })
  );
}

beforeEach(() => vi.clearAllMocks());

describe("reconciliation: completed load → invoice", () => {
  it("carries the invoice identity through to the native projection", async () => {
    scriptSingle(deliveredLoad());

    const result = await readMobileLoadFinance("org-1", "load-1", {
      canManageMoney: true,
    });

    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    // Traceable: the phone names the same invoice the books do.
    expect(result.finance.invoiceNumber).toBe("INV-2026-001");
    expect(result.finance.state).toBe("Sent");
  });

  it("projects EXACTLY the canonical operationalMoney values", async () => {
    const row = deliveredLoad();
    scriptSingle(row);
    const canonical = operationalMoney(row);

    const result = await readMobileLoadFinance("org-1", "load-1", {
      canManageMoney: true,
    });
    if (result.status !== "ok") throw new Error("expected ok");

    // Copied, not recomputed: the projection equals the canonical reader.
    expect(result.finance.grossCents).toBe(canonical!.gross);
    expect(result.finance.driverPayCents).toBe(canonical!.driverPay);
    expect(result.finance.netCents).toBe(canonical!.net);
  });

  it("keeps gross = driverPay + net on the projected load", async () => {
    scriptSingle(deliveredLoad());

    const result = await readMobileLoadFinance("org-1", "load-1", {
      canManageMoney: true,
    });
    if (result.status !== "ok") throw new Error("expected ok");

    expect(result.finance.driverPayCents! + result.finance.netCents!).toBe(
      result.finance.grossCents
    );
  });

  it("honours the split-order grain rather than the raw financials row", async () => {
    // A split Load carries the FULL original order gross on financials; a
    // CONFIRMED compensation row is the real per-load allocation. Projecting
    // the wrong one would double-count revenue across siblings. "Confirmed" is
    // the exact status that makes the allocation canonical — any other value
    // leaves Financials as the rollback floor.
    const split = deliveredLoad({
      compensation: {
        allocatedGrossCents: 50_000,
        driverPayCents: 40_000,
        netProfitCents: 10_000,
        allocationStatus: "Confirmed",
      },
    });
    scriptSingle(split);

    const result = await readMobileLoadFinance("org-1", "load-1", {
      canManageMoney: true,
    });
    if (result.status !== "ok") throw new Error("expected ok");

    expect(result.finance.grossCents).toBe(50_000);
    expect(result.finance.grossCents).toBe(operationalMoney(split)!.gross);
  });

  it("falls back to Financials when the allocation is NOT Confirmed", async () => {
    // An unconfirmed allocation is a proposal, not truth. Treating it as
    // canonical would book money the office has not agreed to.
    const pending = deliveredLoad({
      compensation: {
        allocatedGrossCents: 50_000,
        driverPayCents: 40_000,
        netProfitCents: 10_000,
        allocationStatus: "Pending",
      },
    });
    scriptSingle(pending);

    const result = await readMobileLoadFinance("org-1", "load-1", {
      canManageMoney: true,
    });
    if (result.status !== "ok") throw new Error("expected ok");

    expect(result.finance.grossCents).toBe(GROSS);
    expect(result.finance.grossCents).toBe(operationalMoney(pending)!.gross);
  });

  it("keeps every projected amount an integer number of cents", async () => {
    scriptSingle(deliveredLoad());

    const { receivables } = await readMobileReceivables("org-1", NOW);
    const [row] = receivables;

    expect(Number.isInteger(row.grossCents)).toBe(true);
    expect(row.paidCents === null || Number.isInteger(row.paidCents)).toBe(true);
  });

  it("reconciles the receivable row against the per-load detail", async () => {
    scriptSingle(deliveredLoad());
    const { receivables } = await readMobileReceivables("org-1", NOW);

    scriptSingle(deliveredLoad());
    const detail = await readMobileLoadFinance("org-1", "load-1", {
      canManageMoney: true,
    });
    if (detail.status !== "ok") throw new Error("expected ok");

    // The list and the drawer must never disagree about the same load.
    expect(receivables[0].grossCents).toBe(detail.finance.grossCents);
    expect(receivables[0].invoiceNumber).toBe(detail.finance.invoiceNumber);
    expect(receivables[0].state).toBe(detail.finance.state);
    expect(receivables[0].dueDay).toBe(detail.finance.dueDay);
  });
});

describe("reconciliation: completed load → settlement", () => {
  const statement: StatementVM = {
    meta: {
      statementNumber: 42,
      payrollId: "PR-42",
      workPeriodLabel: "Jul 21 – Jul 27, 2026",
      totalTrips: 1,
      totalMiles: 480,
      milesCoverageLabel: "1 of 1 trips",
    },
    moneySummary: {
      carryAware: true,
      loadGrossCents: DRIVER_PAY,
      earningCents: DRIVER_PAY,
      recurringCents: 5_000,
      deductionsCents: 10_000,
      codCollectedCents: 0,
      netPayCents: DRIVER_PAY - 15_000,
      previousBalanceCents: 0,
      closingBalanceCents: 0,
      payoutCents: DRIVER_PAY - 15_000,
    },
    trips: [
      {
        loadId: "load-1",
        loadNumber: "L-1001",
        origin: "Los Angeles, CA",
        destination: "Phoenix, AZ",
        pickupDate: "2026-07-22",
        deliveryDate: "2026-07-24",
        netCents: DRIVER_PAY,
      },
    ],
    tripRows: [],
    deductions: [
      {
        label: "Fuel advance",
        thisStatementCents: 10_000,
        typeLabel: "Advance",
        date: "2026-07-23",
        splitLabel: null,
      },
    ],
    recurring: [
      {
        label: "Trailer lease",
        appliedAmountCents: 5_000,
        waived: false,
        waivedReason: null,
        decompositionLabel: "Weekly",
      },
    ],
    codCollected: [],
    codPolicyLabel: "Recover COD from driver pay",
  } as unknown as StatementVM;

  it("traces the delivered load into the statement as an immutable trip line", () => {
    const projected = toMobileSettlementStatement({
      id: "stmt-1",
      status: "Finalized",
      statement,
    });

    const trip = projected.trips.find((t) => t.loadId === "load-1");
    expect(trip).toBeDefined();
    expect(trip!.netCents).toBe(DRIVER_PAY);
    expect(trip!.loadNumber).toBe("L-1001");
  });

  it("copies the money summary verbatim — the phone recomputes nothing", () => {
    const projected = toMobileSettlementStatement({
      id: "stmt-1",
      status: "Finalized",
      statement,
    });

    expect(projected.moneySummary).toEqual(statement.moneySummary);
  });

  it("reconciles net pay: earnings − recurring − deductions", () => {
    const projected = toMobileSettlementStatement({
      id: "stmt-1",
      status: "Finalized",
      statement,
    });
    const m = projected.moneySummary;

    expect(m.earningCents - m.recurringCents - m.deductionsCents).toBe(m.netPayCents);
  });

  it("reconciles the trip lines against the stated trip gross", () => {
    const projected = toMobileSettlementStatement({
      id: "stmt-1",
      status: "Finalized",
      statement,
    });

    const summed = projected.trips.reduce((total, t) => total + t.netCents, 0);
    expect(summed).toBe(projected.moneySummary.loadGrossCents);
  });

  it("reconciles the deduction and recurring lines against their totals", () => {
    const projected = toMobileSettlementStatement({
      id: "stmt-1",
      status: "Finalized",
      statement,
    });

    const deductions = projected.deductions.reduce(
      (total, d) => total + d.thisStatementCents,
      0
    );
    const recurring = projected.recurring.reduce(
      (total, r) => total + (r.waived ? 0 : r.appliedAmountCents),
      0
    );

    expect(deductions).toBe(projected.moneySummary.deductionsCents);
    expect(recurring).toBe(projected.moneySummary.recurringCents);
  });

  it("keeps every settlement cent an integer", () => {
    const projected = toMobileSettlementStatement({
      id: "stmt-1",
      status: "Finalized",
      statement,
    });

    for (const value of Object.values(projected.moneySummary)) {
      if (typeof value === "number") expect(Number.isInteger(value)).toBe(true);
    }
    for (const trip of projected.trips) {
      expect(Number.isInteger(trip.netCents)).toBe(true);
    }
  });

  it("carries the driver's share of the SAME load across both surfaces", () => {
    // The AR side shows what the customer owes; the payroll side shows what the
    // driver earned on that same load. Both must agree on the driver split.
    const canonical = operationalMoney(deliveredLoad());
    const projected = toMobileSettlementStatement({
      id: "stmt-1",
      status: "Finalized",
      statement,
    });
    const trip = projected.trips.find((t) => t.loadId === "load-1");

    expect(trip!.netCents).toBe(canonical!.driverPay);
  });
});
