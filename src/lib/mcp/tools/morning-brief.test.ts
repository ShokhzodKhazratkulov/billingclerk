import { describe, expect, it } from "vitest";
import {
  shapeMcpCashPosition,
  type McpCashInputs,
  type McpCashLoad,
} from "@/lib/mcp/cash-position";
import { shapeMorningBrief } from "./morning-brief";

const AS_OF = new Date("2026-08-03T16:00:00.000Z");

function load(
  id: string,
  status: string,
  invoiceStatus: string,
  overrides: Partial<McpCashLoad> = {}
): McpCashLoad {
  return {
    id,
    orderId: null,
    status,
    driverId: "driver-1",
    pickupDate: null,
    deliveryDate: null,
    paymentMethod: "BILL",
    settledOnSettlementId: null,
    tripId: null,
    financials: {
      grossRate: 10_000,
      driverPay: 2_000,
      netProfit: 8_000,
      invoiceStatus,
      dueDate: "2026-08-03T00:00:00.000Z",
      paidDate: null,
    },
    compensation: null,
    order: null,
    ...overrides,
  };
}

describe("shapeMorningBrief", () => {
  it("reuses cash facts, Pending-only unbilled logic, and exact pinned anomalies", () => {
    const inputs: McpCashInputs = {
      loads: [
        load("pending", "Pending", "Sent", {
          driverId: null,
          pickupDate: "2026-08-02T00:00:00.000Z",
        }),
        load("transit", "InTransit", "Sent", {
          deliveryDate: "2026-08-02T00:00:00.000Z",
        }),
        load("unbilled", "Delivered", "Pending"),
        load("already-billed", "Delivered", "Overdue"),
      ],
      codCollections: [],
      settlements: [],
      trips: [],
    };

    const result = shapeMorningBrief(inputs, 4, AS_OF);
    expect(result.cash).toEqual(shapeMcpCashPosition(inputs, AS_OF));
    expect(result.deliveredNotInvoiced).toEqual({
      loadCount: 1,
      grossCents: 10_000,
      grossFormatted: "$100.00",
    });
    expect(result.anomalies).toEqual({
      pending: 1,
      inTransit: 1,
      delivered: 2,
      unassigned: 1,
      pastPickup: 1,
      pastDelivery: 1,
      proposedInbox: 4,
    });
    expect(Object.keys(result.anomalies).sort()).toEqual(
      [
        "pending",
        "inTransit",
        "delivered",
        "unassigned",
        "pastPickup",
        "pastDelivery",
        "proposedInbox",
      ].sort()
    );
  });
});
