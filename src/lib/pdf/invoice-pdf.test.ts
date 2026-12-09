import * as React from "react";
import { describe, it, expect } from "vitest";

import { InvoicePdfDocument, renderInvoicePdf } from "./invoice-pdf";
import type { InvoiceVM } from "@/lib/invoice-document";

/**
 * A type-complete minimal InvoiceVM — money is integer cents (never dollars),
 * dates are "YYYY-MM-DD" strings, exactly as buildInvoiceViewModel emits. The
 * renderer must accept this shape unchanged and produce a real PDF.
 */
const VM: InvoiceVM = {
  company: {
    name: "Acme Logistics LLC",
    address: "100 Dispatch Rd, Chicago, IL 60601",
    phone: "(312) 555-0100",
    usDot: "1234567",
    mcNumber: "987654",
    remitTo: "Remit to: Acme Logistics\nPO Box 42, Chicago, IL 60601",
    hasLogo: false,
    logoVersion: null,
  },
  billTo: {
    name: "Broker Freight Co",
    address: "500 Market St, Dallas, TX 75201",
    email: "ap@brokerfreight.example",
  },
  invoiceNumber: "INV-202607-0001",
  invoiceDate: "2026-07-01",
  dueDate: "2026-07-31",
  status: "Invoiced",
  line: {
    description: "Chicago, IL → Dallas, TX (load 42)",
    vehicle: "2022 Freightliner",
    pickupDate: "2026-06-29",
    deliveryDate: "2026-07-01",
    amountCents: 250050, // $2,500.50 — integer cents
  },
  totalCents: 250050,
};

function textContent(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(textContent).join(" ");
  if (React.isValidElement(value)) {
    return textContent((value.props as { children?: unknown }).children);
  }
  return "";
}

describe("renderInvoicePdf", () => {
  it("renders a non-empty PDF buffer starting with the %PDF magic bytes", async () => {
    const buf = await renderInvoicePdf(VM);
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.length).toBeGreaterThan(0);
    expect(buf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });

  it("renders even when every optional field is absent", async () => {
    const minimal: InvoiceVM = {
      company: {
        name: "Solo Carrier",
        address: null,
        phone: null,
        usDot: null,
        mcNumber: null,
        remitTo: null,
        hasLogo: false,
        logoVersion: null,
      },
      billTo: { name: "Direct Shipper", address: null, email: null },
      invoiceNumber: "Load 7",
      invoiceDate: null,
      dueDate: null,
      status: "Sent",
      line: {
        description: "Origin → Destination",
        vehicle: null,
        pickupDate: null,
        deliveryDate: null,
        amountCents: 100000,
      },
      totalCents: 100000,
    };
    const buf = await renderInvoicePdf(minimal);
    expect(buf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(buf.length).toBeGreaterThan(0);
  });

  it("an assigned invoice renders the factor remit-to and NOA regardless of client payload", () => {
    const assigned: InvoiceVM = {
      ...VM,
      factorAssignment: {
        name: "Trusted Capital Factors",
        remitToAddress: "PO Box 900\nDallas, TX 75201",
        contactEmail: "remit@trusted.example",
        contactPhone: "555-0109",
        noaStampDataUri: null,
      },
    };
    const text = textContent(InvoicePdfDocument({ vm: assigned }));
    expect(text).toContain("NOTICE OF ASSIGNMENT");
    expect(text).toContain("Trusted Capital Factors");
    expect(text).toContain("PO Box 900");
    // Factor assignment replaces—not supplements—the carrier remit-to, so a
    // broker never sees two competing payment destinations.
    expect(text).not.toContain("PO Box 42");
  });
});
