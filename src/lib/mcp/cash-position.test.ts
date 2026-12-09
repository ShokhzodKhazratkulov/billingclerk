import { describe, expect, it } from "vitest";
import {
  settlementCashPayableCents,
  shapeMcpCashPosition,
  type McpCashLoad,
  type McpCashSettlement,
} from "./cash-position";

const AS_OF = new Date("2026-08-03T16:00:00.000Z");

function cashLoad(
  id: string,
  grossRate: number,
  dueDate: string | null,
  overrides: Partial<McpCashLoad> = {}
): McpCashLoad {
  return {
    id,
    orderId: null,
    status: "InTransit",
    driverId: "driver-1",
    pickupDate: null,
    deliveryDate: null,
    paymentMethod: "BILL",
    settledOnSettlementId: null,
    tripId: null,
    financials: {
      grossRate,
      driverPay: 10_000,
      netProfit: grossRate - 10_000,
      invoiceStatus: "Sent",
      dueDate,
      paidDate: null,
    },
    compensation: null,
    order: null,
    ...overrides,
  };
}

function settlement(
  overrides: Partial<McpCashSettlement> = {}
): McpCashSettlement {
  return {
    status: "Finalized",
    ledgerVersion: 1,
    payoutCents: 25_000,
    lines: [],
    ...overrides,
  };
}

describe("shapeMcpCashPosition", () => {
  it("pins every due-day boundary and keeps missing due dates separate", () => {
    const result = shapeMcpCashPosition(
      {
        loads: [
          cashLoad("past", 1_000, "2026-08-02T23:00:00.000Z"),
          cashLoad("today", 2_000, "2026-08-03T23:00:00.000Z"),
          cashLoad("day7", 3_000, "2026-08-10T00:00:00.000Z"),
          cashLoad("day8", 4_000, "2026-08-11T00:00:00.000Z"),
          cashLoad("day30", 5_000, "2026-09-02T00:00:00.000Z"),
          cashLoad("day31", 6_000, "2026-09-03T00:00:00.000Z"),
          cashLoad("none", 7_000, null),
        ],
        codCollections: [],
        settlements: [],
        trips: [],
      },
      AS_OF
    );

    expect(result.receivables).toMatchObject({
      pastDueCents: 1_000,
      dueWithin7Cents: 5_000,
      due8To30Cents: 9_000,
      due31PlusCents: 6_000,
      noDueDateCents: 7_000,
      outstandingCents: 28_000,
      openInvoiceCount: 7,
    });
  });

  it("uses the invoice owner and preserves issued cancelled debt", () => {
    const split = cashLoad("split", 100_000, "2026-08-01", {
      orderId: "order-1",
      compensation: {
        allocatedGrossCents: 40_000,
        driverPayCents: 30_000,
        netProfitCents: 10_000,
        allocationStatus: "Confirmed",
      },
      order: {
        financials: {
          invoiceStatus: "Sent",
          dueDate: "2026-08-01T00:00:00.000Z",
          paidDate: null,
        },
      },
    });
    const splitSibling = cashLoad("split-2", 100_000, "2027-01-01", {
      financials: null,
      orderId: "order-1",
      compensation: {
        allocatedGrossCents: 60_000,
        driverPayCents: 40_000,
        netProfitCents: 20_000,
        allocationStatus: "Confirmed",
      },
      order: {
        financials: {
          invoiceStatus: "Sent",
          dueDate: "2026-08-01T00:00:00.000Z",
          paidDate: null,
        },
      },
    });
    const result = shapeMcpCashPosition(
      {
        loads: [
          split,
          splitSibling,
          cashLoad("paid", 50_000, "2026-07-01", {
            financials: {
              grossRate: 50_000,
              driverPay: 10_000,
              netProfit: 40_000,
              invoiceStatus: "Paid",
              dueDate: "2026-07-01",
              paidDate: "2026-07-02",
            },
          }),
          cashLoad("cod", 60_000, "2026-07-01", {
            paymentMethod: "COD",
          }),
          cashLoad("cancelled", 70_000, "2026-07-01", {
            status: "Cancelled",
          }),
        ],
        codCollections: [],
        settlements: [],
        trips: [],
      },
      AS_OF
    );

    expect(result.receivables.pastDueCents).toBe(170_000);
    expect(result.receivables.pastDueFormatted).toBe("$1,700.00");
    expect(result.receivables.openInvoiceCount).toBe(2);
  });

  it("reports known COD coverage, both payable sources, and the exact net identity", () => {
    const reported = cashLoad("cod-reported", 30_000, null, {
      status: "Delivered",
      paymentMethod: "COD",
    });
    const unreported = cashLoad("cod-unreported", 20_000, null, {
      status: "Delivered",
      paymentMethod: "COD",
    });
    const ar = cashLoad("ar", 100_000, "2026-08-02", {
      status: "Delivered",
      financials: {
        grossRate: 100_000,
        driverPay: 30_000,
        netProfit: 70_000,
        invoiceStatus: "Sent",
        dueDate: "2026-08-02",
        paidDate: null,
      },
    });
    const result = shapeMcpCashPosition(
      {
        loads: [reported, unreported, ar],
        codCollections: [{ loadId: reported.id, amountCents: 25_000 }],
        settlements: [settlement({ payoutCents: 40_000 })],
        trips: [],
      },
      AS_OF
    );

    expect(result.cod).toMatchObject({
      knownOutstandingCents: 25_000,
      reportedLoadCount: 1,
      unreportedDeliveredLoadCount: 1,
      coverage: "partial",
    });
    expect(result.payables).toMatchObject({
      deliveredUnsettledDriverPayCents: 50_000,
      finalizedSettlementPayableCents: 40_000,
      totalDriverPayableCents: 90_000,
    });
    expect(result.netKnownCents).toBe(100_000 + 25_000 - 90_000);
  });

  it("counts a completed Trip payable once and never repeats child Load pay", () => {
    const tripChildA = cashLoad("trip-a", 60_000, "2026-08-02", {
      status: "Delivered",
      tripId: "trip-1",
      financials: {
        grossRate: 60_000,
        driverPay: 40_000,
        netProfit: 20_000,
        invoiceStatus: "Sent",
        dueDate: "2026-08-02",
        paidDate: null,
      },
    });
    const tripChildB = cashLoad("trip-b", 40_000, "2026-08-02", {
      status: "Delivered",
      tripId: "trip-1",
      financials: {
        grossRate: 40_000,
        driverPay: 30_000,
        netProfit: 10_000,
        invoiceStatus: "Sent",
        dueDate: "2026-08-02",
        paidDate: null,
      },
    });

    const result = shapeMcpCashPosition(
      {
        loads: [tripChildA, tripChildB],
        codCollections: [],
        settlements: [],
        trips: [
          {
            id: "trip-1",
            status: "Completed",
            settledOnSettlementId: null,
            compensations: [{ driverPayCents: 55_000 }],
          },
        ],
      },
      AS_OF
    );

    expect(result.payables).toMatchObject({
      deliveredUnsettledDirectPayCents: 0,
      completedUnsettledTripPayCents: 55_000,
      deliveredUnsettledDriverPayCents: 55_000,
      confirmedCompletedTripCount: 1,
      unconfirmedCompletedTripCount: 0,
      tripPayCoverage: "complete",
    });
    // AR remains invoice-grain and therefore retains the two load allocations.
    expect(result.receivables.outstandingCents).toBe(100_000);
  });

  it("reports unknown completed Trip pay instead of converting it to zero", () => {
    const result = shapeMcpCashPosition(
      {
        loads: [],
        codCollections: [],
        settlements: [],
        trips: [
          {
            id: "trip-waiting",
            status: "Completed",
            settledOnSettlementId: null,
            compensations: [],
          },
        ],
      },
      AS_OF
    );

    expect(result.payables).toMatchObject({
      completedUnsettledTripPayCents: 0,
      unconfirmedCompletedTripCount: 1,
      tripPayCoverage: "none_reported",
    });
  });
});

describe("settlementCashPayableCents", () => {
  it("trusts only v1 frozen payout and recomputes/clamps legacy lines", () => {
    expect(settlementCashPayableCents(settlement({ payoutCents: 12_345 }))).toBe(
      12_345
    );
    expect(
      settlementCashPayableCents(
        settlement({
          ledgerVersion: null,
          payoutCents: 999_999,
          lines: [
            { kind: "load", amountCents: 50_000, waivedAt: null },
            { kind: "deduction", amountCents: 20_000, waivedAt: null },
            { kind: "advance", amountCents: 40_000, waivedAt: null },
          ],
        })
      )
    ).toBe(0);
    expect(
      settlementCashPayableCents(
        settlement({ status: "Paid", payoutCents: 50_000 })
      )
    ).toBe(0);
  });

  it("throws instead of clamping corrupt negative payout or line magnitudes", () => {
    expect(() =>
      settlementCashPayableCents(settlement({ payoutCents: -5_000 }))
    ).toThrow(/non-negative safe integer cents/);
    expect(() =>
      settlementCashPayableCents(
        settlement({
          ledgerVersion: null,
          lines: [
            { kind: "deduction", amountCents: -5_000, waivedAt: null },
          ],
        })
      )
    ).toThrow(/non-negative safe integer cents/);
  });
});
