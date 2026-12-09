import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Load } from "@/lib/hooks/use-loads";
import { DispatchBoardKanban } from "./dispatch-board-kanban";

function load(overrides: Partial<Load>): Load {
  return {
    id: "load-1", customerName: "Test customer", customerId: null, customer: null,
    loadNumber: "HS-100", status: "InTransit", vehicleInfo: null,
    origin: "Dallas, TX", destination: "Austin, TX", originAddress: null, destinationAddress: null,
    pickupDate: null, boardPosition: null, delayReason: null, delayedAt: null,
    deliveryDate: null, promisedDeliveryDate: null, distanceMiles: 200, vehicleCount: 3,
    dispatchDate: null, createdAt: "2026-09-07T12:00:00.000Z", paymentTerms: null,
    driverId: "driver-1", driver: { id: "driver-1", name: "Morgan Lane" },
    driverAssigned: null, truckId: null, trailerId: null, truck: null, trailer: null,
    additionalNotes: null, vin: null, vehicleType: null, carrierName: null, carrierMC: null,
    sourceDocumentKey: null, contentHash: null, needsReview: false, paymentMethod: "COD",
    financials: { id: "money-1", grossRate: 123456789, driverPay: 0, netProfit: 123456789,
      invoiceStatus: "Uninvoiced", dueDate: null, invoiceNumber: null, paidDate: null },
    ...overrides,
  };
}

function render(loads: Load[], canMove = true) {
  return renderToStaticMarkup(createElement(DispatchBoardKanban, {
    loads, drivers: [
      { id: "driver-1", name: "Morgan Lane", status: "Active" },
      { id: "driver-2", name: "Riley Chen", status: "Active" },
    ], onOpen: () => {}, onMove: () => {}, now: Date.parse("2026-09-07T12:00:00Z"),
    view: "all", hasSearch: false, canMove,
  }));
}

describe("Dispatch Board driver group context", () => {
  it("names each populated driver group in each independent status column, without resting empty lanes", () => {
    const html = render([
      load({ id: "in-transit" }),
      load({ id: "delivered", status: "Delivered" }),
      load({ id: "other-driver", driverId: "driver-2", driver: { id: "driver-2", name: "Riley Chen" } }),
    ]);
    expect(html.match(/aria-label="Morgan Lane lane"/g)).toHaveLength(2);
    expect(html.match(/aria-label="Riley Chen lane"/g)).toHaveLength(1);
    expect(html).not.toContain('aria-label="Unassigned lane"');
    expect(html).toContain("No pending loads in this view.");
    expect(html).toContain('aria-label="In Transit load cards" tabindex="0"');
    expect(html).toContain('aria-label="Delivered load cards" tabindex="0"');
  });

  it("keeps the 15-card window, full column total and older-record disclosure", () => {
    const html = render(Array.from({ length: 17 }, (_, i) => load({
      id: `load-${i}`, loadNumber: `HS-${i}`,
      pickupDate: `2026-09-${String(i + 1).padStart(2, "0")}T12:00:00Z`,
    })));
    expect(html).toContain('aria-label="In Transit — 17 loads"');
    expect(html.match(/role="button"/g)).toHaveLength(15);
    expect(html).toContain("+2 older — see Table view");
    expect(html).toContain("$20,987,654.13");
  });

  it("preserves operational amount, vehicle and payment details and read-only card access", () => {
    const html = render([load({ loadNumber: "HS-LONG-REFERENCE-123456789", customerName: "Long customer name with full operational context" })], false);
    expect(html).toContain("HS-LONG-REFERENCE-123456789");
    expect(html).toContain("Long customer name with full operational context");
    expect(html).toContain("$1,234,567.89");
    expect(html).toContain("3 cars");
    expect(html).toContain("COD");
    expect(html).toContain('role="button" tabindex="0"');
    expect(html).not.toContain('aria-roledescription="draggable"');
  });
});
