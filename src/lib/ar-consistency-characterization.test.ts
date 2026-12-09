import { beforeEach, describe, expect, it, vi } from "vitest";
import { arAging, outstandingAR, dashboardDrillAmount, topOverdueByCustomer } from "./dashboard-metrics";
import { operationalMoney } from "./load-money";
import { invoiceArBalanceCents } from "./payments/payment-view";
import { mcpCashMetricLoads, shapeMcpCashPosition, type McpCashLoad } from "./mcp/cash-position";

// Acceptance of the invoice-owner/ledger contract and approved cancellation rule.
// Source shape follows split-order.ts: source retains full legacy Financials,
// sibling has none; confirmed compensation allocates gross across both loads.
const now = new Date("2026-09-01T12:00:00Z");
const dueDate = "2026-07-01T00:00:00Z";
import { readMcpCashInputs } from "./mcp/cash-position-read";

type Case = { split?: boolean; paid?: number | null; writeOff?: number | null;
  accessorial?: number; paymentMethod?: string; status?: string; invoiceStatus?: string };
function fixture(options: Case = {}) {
  const measured = options.paid != null || options.writeOff != null;
  const invoice = {
    id: "fin-source", grossRate: 100_000, driverPay: 50_000, netProfit: 50_000,
    paidAmountCents: measured ? options.paid ?? 0 : null, writeOffCents: measured ? options.writeOff ?? 0 : null,
    invoiceAccessorialCents: options.accessorial ?? 0,
    invoiceStatus: options.invoiceStatus ?? "Sent", dueDate,
  };
  const base = {
    orderId: options.split ? "order-1" : null, status: options.status ?? "Delivered",
    paymentMethod: options.paymentMethod ?? "BILL", driverId: null, pickupDate: null,
    deliveryDate: null, settledOnSettlementId: null, tripId: null,
    order: options.split ? { financials: { grossRate: invoice.grossRate,
      paidAmountCents: invoice.paidAmountCents, invoiceStatus: invoice.invoiceStatus,
      invoiceAccessorialCents: invoice.invoiceAccessorialCents, dueDate } } : null,
  };
  const allocation = (gross: number) => ({ allocatedGrossCents: gross,
    driverPayCents: gross / 2, netProfitCents: gross / 2, allocationStatus: "Confirmed" });
  const rows = [{ ...base, id: "source", financials: invoice,
    compensation: options.split ? allocation(60_000) : null },
  ...(options.split ? [{ ...base, id: "sibling", financials: null, compensation: allocation(40_000) }] : [])];
  const excluded = ["COD", "COP"].includes(options.paymentMethod ?? "BILL");
  const expectedInvoice = excluded ? 0 : invoiceArBalanceCents(100_000, invoice.paidAmountCents, invoice.writeOffCents, invoice.invoiceAccessorialCents);
  return { rows, expectedInvoice };
}

// Honor the writer's ACTUAL select. A fake returning whole rows conceals the
// missing compensation projection and made earlier same-helper tests insufficient.
type Selection = { [key: string]: true | { select: Selection } };
function project(row: unknown, select: Selection): unknown {
  if (Array.isArray(row)) return row.map((item) => project(item, select));
  const record = row as Record<string, unknown>;
  return Object.fromEntries(Object.entries(select).map(([key, field]) => [key,
    field === true || record[key] == null ? record[key] : project(record[key], field.select)]));
}
let snapshotRows: McpCashLoad[] = [];
const existingSnapshot = vi.fn();
const writeSnapshot = vi.fn();
const readLoads = vi.fn(({ select }: { select: Selection }) => snapshotRows.map((row) => project(row, select)));
vi.mock("@/lib/with-org", () => ({ withOrg: (_org: string, run: (tx: unknown) => unknown) => run({
  arSnapshot: { findUnique: existingSnapshot, createMany: writeSnapshot },
  load: { findMany: readLoads },
}) }));
import { captureAndPersistArSnapshot } from "./ar-snapshot";
beforeEach(() => {
  existingSnapshot.mockReset().mockResolvedValue(null);
  writeSnapshot.mockReset().mockResolvedValue({ count: 1 });
  readLoads.mockClear();
});

const cases: Array<[string, Case, number]> = [
  ["legacy unknown ledger", {}, 100_000],
  ["legacy partial receipt", { paid: 25_000 }, 75_000],
  ["legacy receipt/write-off/accessorial", { paid: 25_000, writeOff: 10_000, accessorial: 5_000 }, 70_000],
  ["split unknown ledger", { split: true }, 100_000],
  ["split accessorial", { split: true, accessorial: 5_000 }, 105_000],
  ["split partial receipt", { split: true, paid: 25_000 }, 75_000],
  ["split receipt/write-off/accessorial", { split: true, paid: 25_000, writeOff: 10_000, accessorial: 5_000 }, 70_000],
  ["credit with stale Sent status", { split: true, paid: 110_000 }, -10_000],
  ["split COD", { split: true, paymentMethod: "COD", accessorial: 5_000 }, 0],
  ["split COP", { split: true, paymentMethod: "COP" }, 0],
  ["split cancelled invoice preserves debt", { split: true, status: "Cancelled" }, 100_000],
  ["credit remains reportable when marked Paid", { split: true, invoiceStatus: "Paid", paid: 110_000 }, -10_000],
];
describe("AR invoice-owner/ledger consistency", () => {
  it.each(cases)("%s", async (_name, options, expected) => {
    const { rows, expectedInvoice } = fixture(options);
    expect(expectedInvoice).toBe(expected);
    expect(rows.reduce((sum, row) => sum + operationalMoney(row)!.gross, 0)).toBe(100_000);
    expect(outstandingAR(rows)).toBe(expected);
    expect(arAging(rows, now.getTime()).total).toBe(expected);
    if (expected !== 0) {
      expect(rows.filter((row) => row.financials).reduce((sum, row) => sum + dashboardDrillAmount(row, "openBalance"), 0)).toBe(expected);
      expect(topOverdueByCustomer(rows, now.getTime()).reduce((sum, customer) => sum + customer.cents, 0)).toBe(expected);
    }
    // Exercise the actual MCP reader's selection too: a future adapter-only fix
    // must not appear successful while its reader still omits ledger columns.
    const context = { orgId: "synthetic-org", db: {
      load: { findMany: ({ select }: { select: Selection }) => rows.map((row) => project({ ...row, tripLoads: [] }, select)) },
      codCollection: { findMany: () => [] }, settlement: { findMany: () => [] }, trip: { findMany: () => [] },
    } } as unknown as Parameters<typeof readMcpCashInputs>[0];
    const mcpInputs = await readMcpCashInputs(context);
    expect(arAging(mcpCashMetricLoads(mcpInputs.loads), now.getTime()).total).toBe(expected);
    expect(shapeMcpCashPosition(mcpInputs, now).receivables.outstandingCents).toBe(expected);
    snapshotRows = rows;
    await captureAndPersistArSnapshot("synthetic-org", now);
    expect(writeSnapshot.mock.calls[0][0].data.totalCents).toBe(expected);
  });
  it("never recomputes an existing historical snapshot", async () => {
    existingSnapshot.mockResolvedValue({ id: "historical" });
    snapshotRows = fixture({ split: true, paid: 25_000 }).rows;
    expect(await captureAndPersistArSnapshot("synthetic-org", now)).toBeNull();
    expect(readLoads).not.toHaveBeenCalled();
    expect(writeSnapshot).not.toHaveBeenCalled();
  });
});
