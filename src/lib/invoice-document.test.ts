import { describe, expect, it } from "vitest";
import { buildInvoiceViewModel, type BuildInvoiceInput } from "@/lib/invoice-document";

function input(): BuildInvoiceInput {
  return {
    company: {
      name: "Haulspan",
      address: null,
      phone: null,
      usDot: null,
      mcNumber: null,
      remitTo: null,
      hasLogo: false,
      logoVersion: null,
    },
    billTo: { name: "Broker", address: null, email: null },
    invoiceNumber: "INV-ACC-1",
    invoiceDate: "2026-09-01",
    dueDate: "2026-10-01",
    status: "Invoiced",
    load: {
      origin: "Dallas, TX",
      destination: "Austin, TX",
      loadNumber: "L-1",
      vehicleInfo: "2024 Toyota Camry",
      pickupDate: null,
      deliveryDate: "2026-09-01",
    },
    grossRateCents: 100_000,
    invoiceAccessorialCents: 25_000,
    accessorialLines: [{
      id: "acc-1",
      kind: "detention",
      description: "Accessorial — Detention",
      vehicle: null,
      amountCents: 25_000,
    }],
  };
}

describe("buildInvoiceViewModel accessorial crossfoot", () => {
  it("keeps the haul line separate and adds approved accessorials to the face value", () => {
    const invoice = buildInvoiceViewModel(input());
    expect(invoice.line.amountCents).toBe(100_000);
    expect(invoice.accessorialLines).toHaveLength(1);
    expect(invoice.totalCents).toBe(125_000);
  });

  it("refuses a projection that disagrees with the approved ledger", () => {
    expect(() => buildInvoiceViewModel({
      ...input(),
      invoiceAccessorialCents: 24_999,
    })).toThrow(/projection mismatch/i);
  });
});
