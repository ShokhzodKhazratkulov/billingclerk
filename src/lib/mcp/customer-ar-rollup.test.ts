import { describe, expect, it } from "vitest";
import { shapeMcpCustomerArRollup } from "./customer-ar-rollup";

const AS_OF = new Date("2026-08-03T16:00:00.000Z");

function load(
  grossRate: number,
  dueDate: string | null,
  overrides: Partial<{
    status: string;
    paymentMethod: string;
    invoiceStatus: string;
  }> = {}
) {
  return {
    status: overrides.status ?? "Delivered",
    paymentMethod: overrides.paymentMethod ?? "BILL",
    financials: {
      grossRate,
      dueDate,
      invoiceStatus: overrides.invoiceStatus ?? "Sent",
    },
  };
}

describe("shapeMcpCustomerArRollup", () => {
  it("matches the live customer AR filter and exact three-key ordering", () => {
    const rows = shapeMcpCustomerArRollup(
      [
        {
          id: "b",
          name: "Beta",
          loads: [load(90_000, "2026-08-01T00:00:00.000Z")],
        },
        {
          id: "a",
          name: "Alpha",
          loads: [
            load(20_000, "2026-07-01T00:00:00.000Z"),
            load(100_000, "2026-09-01T00:00:00.000Z"),
          ],
        },
        {
          id: "c",
          name: "Charlie",
          loads: [load(10_000, "2026-08-01T00:00:00.000Z")],
        },
      ],
      AS_OF
    );

    expect(rows.map((row) => row.customerId)).toEqual(["a", "b", "c"]);
    expect(rows[0]).toMatchObject({
      openArCents: 120_000,
      pastDueCents: 20_000,
      oldestPastDueDays: 33,
    });
  });

  it("includes one-day overdue but excludes due-today, paid and COD while preserving cancelled debt", () => {
    const [row] = shapeMcpCustomerArRollup(
      [
        {
          id: "customer-1",
          name: "Acme",
          loads: [
            load(10_000, "2026-08-02T23:59:59.000Z"),
            load(20_000, "2026-08-03T00:00:00.000Z"),
            load(30_000, "2026-07-01T00:00:00.000Z", {
              invoiceStatus: "Paid",
            }),
            load(40_000, "2026-07-01T00:00:00.000Z", {
              paymentMethod: "COD",
            }),
            load(50_000, "2026-07-01T00:00:00.000Z", {
              status: "Cancelled",
            }),
          ],
        },
      ],
      AS_OF
    );

    expect(row).toMatchObject({
      openInvoiceCount: 3,
      openArCents: 80_000,
      pastDueInvoiceCount: 2,
      pastDueCents: 60_000,
      oldestPastDueDays: 33,
    });
  });

  it("subtracts measured receipts and write-offs from open and past-due AR", () => {
    const partial = load(100_000, "2026-07-01T00:00:00.000Z");
    Object.assign(partial.financials, { paidAmountCents: 60_000, writeOffCents: 5_000 });
    const [row] = shapeMcpCustomerArRollup(
      [{ id: "customer-1", name: "Acme", loads: [partial] }],
      AS_OF,
    );
    expect(row).toMatchObject({ openArCents: 35_000, pastDueCents: 35_000 });
  });
});
