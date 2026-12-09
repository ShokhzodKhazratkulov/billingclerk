import { describe, expect, it } from "vitest";
import type { Load } from "@/lib/hooks/load-types";
import { AR_EXPORT_HEADER, agingBucketFor, arExportCsv, arExportRow, bulkEligibility, summarizeBulk } from "./ar-worklist";

const NOW = Date.UTC(2026, 8, 7);
function load(over: Partial<Load> & { fin?: Partial<NonNullable<Load["financials"]>> | null }): Load {
  const { fin, ...rest } = over;
  const financials = fin === null ? null : { grossRate: 100_000, invoiceAccessorialCents: 0, driverPay: 70_000, netProfit: 30_000, invoiceStatus: "Sent", dueDate: "2026-08-01T00:00:00.000Z", invoiceNumber: "INV-1", paidAmountCents: 0, writeOffCents: 0, invoicedAt: "2026-07-01T00:00:00.000Z", assignedFactorId: null, ...fin } as unknown as NonNullable<Load["financials"]>;
  return { id: "l1", customerName: "Acme, Inc.", loadNumber: "L-1", status: "Delivered", paymentMethod: "BILL", paymentTerms: "Net 30", origin: "A", destination: "B", financials, ...rest } as unknown as Load;
}

describe("AR worklist — export rows and bulk eligibility (pure, C-2)", () => {
  it("buckets by calendar days past due; a paid or COD invoice has no bucket", () => {
    expect(agingBucketFor(load({}), NOW)).toBe("d31_60"); // due Aug 1 → 37 days
    expect(agingBucketFor(load({ fin: { dueDate: "2026-09-01T00:00:00.000Z" } }), NOW)).toBe("current");
    expect(agingBucketFor(load({ fin: { dueDate: "2026-05-01T00:00:00.000Z" } }), NOW)).toBe("d90plus");
    expect(agingBucketFor(load({ fin: { invoiceStatus: "Paid" } }), NOW)).toBeNull();
    expect(agingBucketFor(load({ paymentMethod: "COD" }), NOW)).toBeNull();
  });
  it("a row carries plain decimals, escaped text and the balance from the one AR authority", () => {
    const row = arExportRow(load({ fin: { paidAmountCents: 25_000, invoiceAccessorialCents: 5_000 } }), NOW);
    expect(row).toHaveLength(AR_EXPORT_HEADER.length);
    expect(row[0]).toBe('"Acme, Inc."');
    expect(row.slice(4, 8)).toEqual(["2026-07-01", "2026-08-01", "37", "31-60"]);
    expect(row.slice(8, 13)).toEqual(["1000.00", "50.00", "250.00", "0.00", "800.00"]);
    const csv = arExportCsv([load({})], NOW);
    expect(csv.split("\n")[0]).toBe(AR_EXPORT_HEADER.join(","));
    expect(csv.split("\n")).toHaveLength(2);
  });
  it("resend needs an invoice that is not paid; a call needs an open invoice; pending/COD loads are skipped", () => {
    const e = bulkEligibility([load({ id: "a" }), load({ id: "b", fin: { invoiceStatus: "Paid" } }), load({ id: "c", fin: { invoiceStatus: "Pending", invoiceNumber: null } }), load({ id: "d", paymentMethod: "COD" }), load({ id: "e", fin: null })]);
    expect(e.resend.map((l) => l.id)).toEqual(["a"]);
    expect(e.call.map((l) => l.id)).toEqual(["a"]);
    expect(summarizeBulk("resent", { done: 1, skipped: 4, failed: 0, duplicates: 0 })).toBe("1 resent · 4 not eligible");
  });
});
