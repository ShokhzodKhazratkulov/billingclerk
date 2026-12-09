import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ReportRow } from "@/lib/report-fields";
import {
  summarizeTripReportRows,
  tripReportCsv,
  tripReportMetrics,
  tripReportPreset,
  TRIP_REPORT_PRESETS,
} from "@/lib/trip-report-presets";
import { TripReportPrintDocument } from "./trip-report-workspace";

function row(confirmed = true): ReportRow {
  return {
    id: "load-1",
    loadNumber: "ORD-402845",
    status: "Delivered",
    origin: "Miami, FL",
    destination: "Dallas, TX",
    vehicleInfo: "2024 Toyota Camry",
    vin: "VIN-1",
    vehicleCount: 1,
    pickupDate: "2026-08-20T00:00:00.000Z",
    deliveryDate: "2026-08-22T00:00:00.000Z",
    createdAt: "2026-08-19T00:00:00.000Z",
    paymentTerms: "Net 30",
    customerName: "Acme",
    driver: { name: "Marcus" },
    customer: { name: "Acme", mcNumber: null, email: null, phone: null },
    trip: {
      id: "trip-1",
      number: "TRIP-2041",
      status: "Completed",
      driverName: "Marcus",
      truck: "T-12",
      trailer: "R-9",
      plannedMiles: 353,
      actualMiles: null,
      stopCount: 2,
      loadCount: 1,
      vehicleCount: 1,
      grossCents: confirmed ? 180_000 : null,
      payCents: confirmed ? 126_000 : null,
      contributionCents: confirmed ? 54_000 : null,
    },
    tripEvidence: {
      movementCount: 1,
      deliveredMovementCount: 1,
      completedInspectionCount: 1,
      documentCount: 2,
      openExceptionCount: 0,
      codRequired: true,
      codReportedCents: 0,
      codOutsideTrip: false,
      codAmountUnverified: false,
    },
    financials: {
      grossRate: confirmed ? 180_000 : null,
      grossRateBasis: confirmed ? "confirmed" : null,
      driverPay: null,
      netProfit: null,
      invoiceStatus: "Invoiced",
      invoiceNumber: "INV-1",
      dueDate: null,
      paidDate: null,
    },
  };
}

function render(
  presetKey: "run-sheet" | "profitability" | "closeout",
  confirmed = true,
  notices: string[] = []
) {
  const rows = [row(confirmed)];
  return renderToStaticMarkup(React.createElement(TripReportPrintDocument, {
    tripNumber: "TRIP-2041",
    tripName: "Florida to Texas",
    preset: tripReportPreset(presetKey),
    rows,
    summary: summarizeTripReportRows(rows),
    notices,
  }));
}

describe("TripReportPrintDocument", () => {
  it("prints a dispatcher-ready run sheet with exact Trip identity", () => {
    const html = render("run-sheet");
    expect(html).toContain("Haulspan Command");
    expect(html).toContain("TRIP-2041 · Florida to Texas");
    expect(html).toContain("Order ID");
    expect(html).toContain("ORD-402845");
    expect(html).toContain("VIN-1");
  });

  it("prints confirmed Trip economics without summing child rows", () => {
    const html = render("profitability");
    expect(html).toContain("Confirmed Trip gross");
    expect(html).toContain("$1,800.00");
    // The per-mile denominator is stated on the sheet, not implied.
    expect(html).toContain("Mileage basis");
    expect(html).toContain("353 planned miles");
    expect(html).toContain("Contribution per mile");
  });

  it("labels unknown economics honestly and preserves a reported $0 COD closeout", () => {
    const profitability = render("profitability", false);
    expect(profitability).toContain("Not confirmed");
    expect(profitability).not.toContain("$0.00");

    const closeout = render("closeout");
    expect(closeout).toContain("Closeout &amp; evidence");
    expect(closeout).toContain("$0.00");
    expect(closeout).toContain("Delivery evidence");
  });

  /**
   * HS-12 (defect C): the profitability CSV exported "Gross per mile" and
   * "Contribution per mile" that no rendered surface showed — money leaving the
   * system unreviewed. Screen, print, and CSV now read ONE metric list, and
   * this asserts the rendered surface really carries every exported metric.
   */
  it("renders every metric the CSV exports for each preset", () => {
    for (const preset of TRIP_REPORT_PRESETS) {
      const rows = [row()];
      const summary = summarizeTripReportRows(rows);
      const html = render(preset.key);
      const csv = tripReportCsv({ tripNumber: "TRIP-2041" }, preset, rows, summary);
      const csvLabels = csv
        .split("\n\n")[0]
        .split("\n")
        .slice(1)
        .map((line) => line.split(",")[0])
        .filter((label) => label !== "Trip" && label !== "Report" && label !== "Money notice");
      expect(csvLabels).toEqual(tripReportMetrics(preset.key, summary).map((metric) => metric.label));
      for (const label of csvLabels) {
        expect(html).toContain(label);
      }
    }
  });

  it("prints the row Rate basis and any degraded-money notice with the numbers", () => {
    const unconfirmed = render("profitability", false, [
      "Report Trip trip-1 compensation does not reconcile",
    ]);
    expect(unconfirmed).toContain("Rate basis");
    expect(unconfirmed).toContain("does not reconcile");
    expect(unconfirmed).toContain("Not confirmed");

    expect(render("profitability")).toContain("Confirmed allocation");
  });
});
