import { describe, expect, it } from "vitest";
import { countsForInvoiceAr, invoiceArForLoad, invoiceOwnerRows, isOpenInvoiceAr } from "./invoice-ar";
const invoice = { id: "fin", grossRate: 100_000, invoiceAccessorialCents: 5_000,
  paidAmountCents: 25_000, writeOffCents: 10_000, invoiceStatus: "Sent", invoiceNumber: "INV-1" };
const load = { id: "source", status: "Delivered", paymentMethod: "BILL", financials: invoice };
describe("invoice-owner receivables", () => {
  it("uses the whole invoice and ledger, independent of allocation or cancellation", () => {
    expect(invoiceArForLoad({ ...load, status: "Cancelled" })).toBe(70_000);
    expect(isOpenInvoiceAr({ ...load, status: "Cancelled" })).toBe(true);
    expect(invoiceOwnerRows([load, { ...load, id: "sibling", financials: null }])).toEqual([load]);
  });
  it("deduplicates the same identity and rejects conflicting ownership or cents", () => {
    expect(invoiceOwnerRows([load, { ...load }])).toHaveLength(1);
    expect(() => invoiceOwnerRows([load, { ...load, id: "other" }])).toThrow("Conflicting invoice projection");
    expect(() => invoiceOwnerRows([load, { ...load, financials: { ...invoice, paidAmountCents: 0 } }])).toThrow("Conflicting invoice projection");
    expect(invoiceOwnerRows([load, { ...load, financials: { ...invoice, id: "fin2" } }])).toHaveLength(2);
  });
  it("keeps driver collections and unbilled cancellations out of receivables", () => {
    expect(countsForInvoiceAr({ ...load, paymentMethod: "COD" })).toBe(false);
    expect(countsForInvoiceAr({ ...load, paymentMethod: "COP" })).toBe(false);
    expect(countsForInvoiceAr({ ...load, status: "Cancelled", financials: {
      ...invoice, invoiceStatus: "Pending", invoiceNumber: null,
    } })).toBe(false);
  });
  it("distinguishes a retained void history from never-invoiced legacy work", () => {
    const pending = { ...load, financials: { ...invoice, invoiceStatus: "Pending", invoiceNumber: null } };
    expect(isOpenInvoiceAr(pending)).toBe(true);
    expect(isOpenInvoiceAr({ ...pending, financials: { ...pending.financials, invoiceVoidedAt: new Date() } })).toBe(false);
  });
  it("retains measured credits, excludes paid unknowns and rejects missing invoice money", () => {
    expect(isOpenInvoiceAr({ ...load, financials: { ...invoice, invoiceStatus: "Paid", paidAmountCents: 110_000 } })).toBe(true);
    expect(invoiceArForLoad({ ...load, financials: { ...invoice, invoiceStatus: "Paid", paidAmountCents: null, writeOffCents: null } })).toBe(0);
    expect(() => invoiceArForLoad({ ...load, financials: { ...invoice, grossRate: null } })).toThrow("integer gross");
  });
});
