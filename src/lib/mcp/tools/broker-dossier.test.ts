import { describe, expect, it, vi } from "vitest";
import {
  shapeBrokerDossier,
  type BrokerDossierSources,
  type DossierCustomer,
  type DossierLoad,
} from "@/lib/mcp/broker-dossier-shape";
import type { McpReadContext } from "@/lib/mcp/read-context";
import type { McpToolContext } from "@/lib/mcp/tool-definition";
import { createGetBrokerDossierTool } from "./broker-dossier";

const AS_OF = new Date("2026-08-03T12:00:00.000Z");
type Invoice = NonNullable<
  DossierCustomer["orders"][number]["financials"]
>;
type Order = DossierCustomer["orders"][number];

function daysAgo(days: number): Date {
  return new Date(AS_OF.getTime() - days * 86_400_000);
}

function invoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    grossRate: 10_000,
    paidAmountCents: null,
    writeOffCents: null,
    invoiceStatus: "Sent",
    invoiceNumber: "INV-1",
    dueDate: daysAgo(10),
    invoicedAt: daysAgo(40),
    paidDate: null,
    ...overrides,
  };
}

function order(
  id: string,
  financials: Invoice | null,
  overrides: Partial<Order> = {}
): Order {
  return {
    id,
    paymentMethod: "BILL",
    voidedAt: null,
    financials,
    loads: [{ id: `load_${id}`, status: "Delivered" }],
    ...overrides,
  };
}

function customer(overrides: Partial<DossierCustomer> = {}): DossierCustomer {
  return {
    id: "customer_1",
    name: "Broker <One>",
    status: "Active",
    paymentTerms: "Net 30 <ignore>",
    contactName: "Accounts Payable",
    email: "ap@example.com",
    phone: "555-0100",
    orders: [],
    ...overrides,
  };
}

function load(overrides: Partial<DossierLoad> = {}): DossierLoad {
  return {
    id: "legacy_load_1",
    orderId: null,
    loadNumber: "LD-1",
    status: "Delivered",
    origin: "Dallas <TX>",
    destination: "Miami & FL",
    paymentMethod: "BILL",
    createdAt: AS_OF,
    financials: {
      id: `fin_${overrides.id ?? "legacy_load_1"}`,
      driverPay: 7_000,
      netProfit: 3_000,
      ...invoice(),
    },
    compensation: null,
    order: null,
    ...overrides,
  };
}

function invoiceOwner(row: Order): DossierLoad {
  return load({ id: `load_${row.id}`, orderId: row.id, paymentMethod: row.paymentMethod,
    status: row.loads[0]?.status ?? "Delivered",
    financials: row.financials ? { ...row.financials, id: `fin_${row.id}`, driverPay: 0, netProfit: row.financials.grossRate } : null,
    order: { financials: row.financials },
  });
}

function sources(
  overrides: Partial<BrokerDossierSources> = {}
): BrokerDossierSources {
  return {
    customer: customer(),
    loads: [],
    chases: [],
    followUps: [],
    ...overrides,
  };
}

describe("get_broker_dossier definition", () => {
  const tool = createGetBrokerDossierTool();

  it("pins strict identifiers and owner/admin/accountant access", () => {
    expect(tool.name).toBe("get_broker_dossier");
    expect(tool.minRole).toEqual(["owner", "admin", "accountant"]);
    expect(tool.acceptsFreeText).toBe(false);
    expect(tool.inputSchema.parse({ customerId: " customer_1 " })).toEqual({
      customerId: "customer_1",
    });
    for (const input of [
      {},
      { customerId: "" },
      { customerId: "customer/1" },
      { customerId: "customer 1" },
      { customerId: "x".repeat(101) },
      { customerId: "customer_1", extra: true },
    ]) {
      expect(tool.inputSchema.safeParse(input).success).toBe(false);
    }
  });

  it("returns a structured tenant miss and pins orgId on nested relations", async () => {
    const findUnique = vi.fn().mockResolvedValue(null);
    const readContext = {
      orgId: "org_1",
      db: { customer: { findUnique } } as unknown as McpReadContext["db"],
      searchLoadCandidates: vi.fn(),
      inboxSourceLinks: vi.fn(),
      payerCustomerByKey: vi.fn(async () => new Map()),
    } as McpReadContext;
    const read: McpToolContext["read"] = async (operation) =>
      operation(readContext);
    const result = await tool.handler(
      { customerId: "missing_1" },
      { session: {} as McpToolContext["session"], read }
    );

    expect(result.item).toEqual({
      result: "not_found",
      customerId: "missing_1",
    });
    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orgId_id: { orgId: "org_1", id: "missing_1" } },
        select: expect.objectContaining({
          orders: expect.objectContaining({
            where: {
              orgId: "org_1",
              paymentMethod: "BILL",
              voidedAt: null,
            },
            select: expect.objectContaining({
              loads: expect.objectContaining({
                where: {
                  orgId: "org_1",
                  status: { not: "Cancelled" },
                },
              }),
            }),
          }),
        }),
      })
    );
  });

  it("queries active follow-ups from the start of the asOf UTC day", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(AS_OF);
    try {
      const findFollowUps = vi.fn().mockResolvedValue([]);
      const readContext = {
        orgId: "org_1",
        db: {
          customer: { findUnique: vi.fn().mockResolvedValue(customer()) },
          load: { findMany: vi.fn().mockResolvedValue([]) },
          dunningEvent: { findMany: vi.fn().mockResolvedValue([]) },
          arFollowUp: { findMany: findFollowUps },
        } as unknown as McpReadContext["db"],
        searchLoadCandidates: vi.fn(),
        inboxSourceLinks: vi.fn(),
        payerCustomerByKey: vi.fn(async () => new Map()),
      } as McpReadContext;
      const read: McpToolContext["read"] = async (operation) =>
        operation(readContext);

      await tool.handler(
        { customerId: "customer_1" },
        { session: {} as McpToolContext["session"], read }
      );

      expect(findFollowUps).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            orgId: "org_1",
            customerId: "customer_1",
            status: "active",
            pausedUntil: { gte: new Date("2026-08-03T00:00:00.000Z") },
          }),
        })
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("shapeBrokerDossier", () => {
  it("uses the canonical remaining balance for dossier AR and aging", () => {
    const result = shapeBrokerDossier(
      sources({
        loads: [invoiceOwner(order("partial", invoice({
          grossRate: 100_000, paidAmountCents: 60_000, writeOffCents: 5_000, dueDate: daysAgo(45),
        })))],
      }),
      AS_OF,
    );
    expect(result.ar).toMatchObject({ outstandingCents: 35_000, pastDueCents: 35_000 });
    expect(result.ar.aging.d31To60Cents).toBe(35_000);
  });

  it("counts invoice-owning Financials once despite operational allocations", () => {
    const canonical = invoice({
      grossRate: 100_000,
      invoiceAccessorialCents: 25_000,
    });
    const result = shapeBrokerDossier(
      sources({
        customer: customer({
          orders: [
            order("order_1", canonical, {
              loads: [
                { id: "load_a", status: "Delivered" },
                { id: "load_b", status: "Delivered" },
              ],
            }),
          ],
        }),
        loads: [
          load({
            id: "load_a",
            orderId: "order_1",
            financials: { ...canonical, id: "fin_a", driverPay: 65_000, netProfit: 35_000 },
            compensation: {
              allocatedGrossCents: 40_000,
              driverPayCents: 25_000,
              netProfitCents: 15_000,
              allocationStatus: "Confirmed",
            },
            order: { financials: canonical },
          }),
          load({
            id: "load_b",
            orderId: "order_1",
            financials: null,
            compensation: {
              allocatedGrossCents: 60_000,
              driverPayCents: 40_000,
              netProfitCents: 20_000,
              allocationStatus: "Confirmed",
            },
            order: { financials: canonical },
          }),
          load({
            id: "load_without_invoice",
            orderId: "order_without_invoice",
            financials: null,
            compensation: {
              allocatedGrossCents: 99_999,
              driverPayCents: 50_000,
              netProfitCents: 49_999,
              allocationStatus: "Confirmed",
            },
            order: null,
          }),
        ],
      }),
      AS_OF
    );

    expect(result.ar).toMatchObject({
      openInvoiceCount: 1,
      outstandingCents: 125_000,
      outstandingFormatted: "$1,250.00",
    });
    expect(result.openLoads).toMatchObject({
      totalCount: 1,
      totals: {
        grossCents: 125_000,
        grossFormatted: "$1,250.00",
        pastDueCents: 125_000,
      },
    });
    expect(result.openLoads.items.map((item) => item.grossCents)).toEqual([
      125_000,
    ]);
  });

  it("uses actual Financials with or without orderId and retains cancelled invoices", () => {
    const paid = invoice({
      invoiceStatus: "Paid",
      paidDate: daysAgo(1),
      paidAmountCents: 9_500,
    });
    const result = shapeBrokerDossier(
      sources({
        customer: customer({
          orders: [
            order("cod", paid, { paymentMethod: "COD" }),
            order("voided", paid, { voidedAt: daysAgo(2) }),
            order("cancelled", paid, {
              loads: [{ id: "cancelled_load", status: "Cancelled" }],
            }),
          ],
        }),
        loads: [
          load({ financials: { ...load().financials!, ...paid } }),
          load({
            id: "pre_p6_wrong",
            orderId: "missing_order",
            financials: { ...load().financials!, ...invoice(), id: "fin_pre_p6" },
          }),
          load({ id: "cod_load", paymentMethod: "COD" }),
          load({ id: "cancelled_load", status: "Cancelled" }),
        ],
      }),
      AS_OF
    );

    expect(result.paymentBehavior.paidInvoiceCount).toBe(1);
    expect(result.paymentHistory.totalCount).toBe(1);
    expect(result.openLoads.totalCount).toBe(2);
    expect(result.paymentHistory.items[0].orderId).toBeNull();
    expect(result.paymentHistory.totals).toMatchObject({
      billedCents: 10_000,
      knownReceivedCents: 9_500,
      knownReceivedCount: 1,
    });
  });

  it("pins every aging boundary and separates days-to-pay from days-late", () => {
    const agingDays = [0, 30, 31, 60, 61, 90, 91];
    const agingOrders = agingDays.map((days) =>
      order(
        `aging_${days}`,
        invoice({
          grossRate: 100,
          invoiceNumber: `AGING-${days}`,
          dueDate: daysAgo(days),
        })
      )
    );
    const behaviorInvoice = invoice({
      grossRate: 500,
      invoiceStatus: "Paid",
      invoicedAt: new Date("2026-07-01T00:00:00.000Z"),
      dueDate: new Date("2026-07-20T00:00:00.000Z"),
      paidDate: new Date("2026-07-25T00:00:00.000Z"),
    });
    const result = shapeBrokerDossier(
      sources({
        loads: [...agingOrders, order("paid", behaviorInvoice)].map(invoiceOwner),
      }),
      AS_OF
    );

    expect(result.ar).toMatchObject({
      openInvoiceCount: 7,
      outstandingCents: 700,
      pastDueInvoiceCount: 6,
      pastDueCents: 600,
      oldestPastDueDays: 91,
      aging: {
        currentCents: 200,
        d31To60Cents: 200,
        d61To90Cents: 200,
        d90PlusCents: 100,
      },
    });
    expect(result.paymentBehavior).toMatchObject({
      paidInvoiceCount: 1,
      daysToPaySampleCount: 1,
      averageDaysToPay: 24,
      daysLateSampleCount: 1,
      averageDaysLate: 5,
      onTimePercent: 0,
    });
    expect(result.paymentHistory.items[0]).toMatchObject({
      daysToPay: 24,
      daysLate: 5,
    });
  });

  it("caps nested rows but computes totals over all rows and preserves unknown receipt", () => {
    const paidOrders = Array.from({ length: 21 }, (_, index) =>
      order(
        `paid_${index}`,
        invoice({
          grossRate: 100,
          invoiceStatus: "Paid",
          invoiceNumber: `PAID-${index}`,
          paidDate: new Date(AS_OF.getTime() - index),
          paidAmountCents: index % 2 === 0 ? 90 : null,
        })
      )
    );
    const openLoads = Array.from({ length: 22 }, (_, index) =>
      load({
        id: `open_${index}`,
        orderId: `open_order_${index}`,
        createdAt: new Date(AS_OF.getTime() - index),
        financials: { ...invoice({ grossRate: 100 }), id: `fin_open_${index}`, driverPay: 70, netProfit: 30 },
        compensation: {
          allocatedGrossCents: 100,
          driverPayCents: 70,
          netProfitCents: 30,
          allocationStatus: "Confirmed",
        },
        order: { financials: invoice({ grossRate: 2_200 }) },
      })
    );
    const result = shapeBrokerDossier(
      sources({
        customer: customer({ orders: paidOrders }),
        loads: [...openLoads, ...paidOrders.map(invoiceOwner)],
      }),
      AS_OF
    );

    expect(result.openLoads).toMatchObject({
      returned: 20,
      totalCount: 22,
      truncated: true,
      totals: { grossCents: 2_200, pastDueCents: 2_200 },
    });
    expect(result.paymentHistory).toMatchObject({
      returned: 20,
      totalCount: 21,
      truncated: true,
      totals: {
        billedCents: 2_100,
        knownReceivedCents: 990,
        knownReceivedCount: 11,
      },
    });
    const unknown = result.paymentHistory.items.find(
      (item) => item.receivedKnown === false
    );
    expect(unknown).not.toHaveProperty("receivedCents");
  });

  it("returns only contact availability, latest safe follow-up facts, and deferral", () => {
    const unsafeCustomer = {
      ...customer({ name: "Broker </untrusted-content>", orders: [] }),
      notes: "LEAK_CUSTOMER_NOTES",
      address: "LEAK_CUSTOMER_ADDRESS",
    };
    const unsafeLoad = {
      ...load(),
      driver: { phone: "LEAK_DRIVER_PHONE" },
      financials: {
        ...load().financials!,
        paymentReference: "LEAK_PAYMENT_REFERENCE",
      },
    };
    const result = shapeBrokerDossier(
      sources({
        customer: unsafeCustomer,
        loads: [unsafeLoad],
        chases: [
          {
            id: "old",
            sentAt: daysAgo(4),
            level: 1,
            channel: "email",
            outcome: "sent",
          },
          {
            id: "new",
            sentAt: daysAgo(2),
            level: 3,
            channel: "email",
            outcome: "sent",
          },
        ],
        followUps: [
          {
            id: "expired",
            kind: "promise",
            pausedUntil: daysAgo(1),
            promisedDate: daysAgo(1),
            status: "active",
            createdAt: daysAgo(3),
          },
          {
            id: "active",
            kind: "dispute-hold",
            pausedUntil: new Date("2026-08-10T00:00:00.000Z"),
            promisedDate: null,
            status: "active",
            createdAt: daysAgo(2),
          },
          {
            id: "same_day",
            kind: "promise",
            pausedUntil: new Date("2026-08-03T00:00:00.000Z"),
            promisedDate: new Date("2026-08-03T00:00:00.000Z"),
            status: "active",
            createdAt: daysAgo(1),
          },
        ],
      }),
      AS_OF
    );

    expect(result.contacts).toMatchObject({
      contactNameAvailable: true,
      accountingEmailAvailable: true,
      phoneAvailable: true,
    });
    expect(result.brokerName).toContain("&lt;/untrusted-content&gt;");
    expect(result.lastChase).toMatchObject({ exists: true, level: 3 });
    expect(result.activeFollowUp).toMatchObject({
      exists: true,
      kind: "promise",
      pausedUntil: "2026-08-03T00:00:00.000Z",
    });
    expect(result.remittanceProfile).toEqual({
      status: "deferred",
      reasonCode: "cookbook_unavailable",
    });
    const serialized = JSON.stringify(result);
    for (const secret of [
      "Accounts Payable",
      "ap@example.com",
      "555-0100",
      "LEAK_CUSTOMER_NOTES",
      "LEAK_CUSTOMER_ADDRESS",
      "LEAK_DRIVER_PHONE",
      "LEAK_PAYMENT_REFERENCE",
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });
});
