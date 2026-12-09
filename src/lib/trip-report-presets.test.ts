import { describe, expect, it } from "vitest";
import { resolveFields, type ReportRow } from "./report-fields";
import { csvEscape } from "./table-export";
import {
  summarizeTripReportRows,
  tripReportCsv,
  tripReportPreset,
  TRIP_REPORT_ALL_FIELDS,
  TRIP_REPORT_PRESETS,
} from "./trip-report-presets";

const trip = {
  id: "trip-1",
  number: "TRIP-2041",
  status: "InTransit",
  driverName: "Marcus",
  truck: "T-12",
  trailer: "R-9",
  plannedMiles: 1_009,
  actualMiles: 1_000,
  stopCount: 4,
  loadCount: 2,
  vehicleCount: 3,
  grossCents: 250_625,
  payCents: 175_438,
  contributionCents: 75_187,
};

function row(id: string, over: Partial<ReportRow> = {}): ReportRow {
  return {
    id,
    loadNumber: `LOAD-${id}`,
    status: "Delivered",
    origin: "Miami, FL",
    destination: "Dallas, TX",
    vehicleInfo: "2024 Toyota Camry",
    vin: `VIN-${id}`,
    vehicleCount: 1,
    pickupDate: "2026-08-20T00:00:00.000Z",
    deliveryDate: "2026-08-22T00:00:00.000Z",
    createdAt: "2026-08-19T00:00:00.000Z",
    paymentTerms: "Net 30",
    customerName: "Acme",
    driver: { name: "Marcus" },
    customer: { name: "Acme", mcNumber: null, email: null, phone: null },
    trip,
    tripEvidence: {
      movementCount: 1,
      deliveredMovementCount: 1,
      completedInspectionCount: 1,
      documentCount: 2,
      openExceptionCount: 1,
      codRequired: true,
      codReportedCents: 0,
      codOutsideTrip: false,
      codAmountUnverified: false,
    },
    financials: {
      grossRate: 125_000,
      grossRateBasis: "confirmed",
      driverPay: null,
      netProfit: null,
      invoiceStatus: "Invoiced",
      invoiceNumber: `INV-${id}`,
      dueDate: null,
      paidDate: null,
    },
    ...over,
  };
}

describe("Trip report presets", () => {
  it("uses only unique registry-backed fields and one stable request union", () => {
    const presetFields = TRIP_REPORT_PRESETS.flatMap((preset) => preset.fields);
    for (const preset of TRIP_REPORT_PRESETS) {
      expect(resolveFields([...preset.fields]).map((field) => field.key)).toEqual(preset.fields);
      expect(new Set(preset.fields).size).toBe(preset.fields.length);
    }
    expect(TRIP_REPORT_ALL_FIELDS).toEqual([...new Set(presetFields)]);
  });

  it("reads repeated Trip money once, prefers actual miles, and preserves reported $0 COD", () => {
    const second = row("2", {
      tripEvidence: {
        movementCount: 2,
        deliveredMovementCount: 1,
        completedInspectionCount: 0,
        documentCount: 3,
        openExceptionCount: 0,
        codRequired: false,
        codReportedCents: null,
        codOutsideTrip: false,
        codAmountUnverified: false,
      },
    });
    const summary = summarizeTripReportRows([row("1"), second]);

    expect(summary).toMatchObject({
      tripId: "trip-1",
      rowCount: 2,
      mileageBasis: "actual",
      mileage: 1_000,
      grossCents: 250_625,
      driverPayCents: 175_438,
      contributionCents: 75_187,
      grossPerMileCents: 251,
      contributionPerMileCents: 75,
      deliveredMovementCount: 2,
      movementCount: 3,
      evidenceReadyLoadCount: 1,
      documentCount: 5,
      openExceptionCount: 1,
      codRequiredCount: 1,
      codReportedCount: 1,
      codReportedCents: 0,
      codOutsideTripCount: 0,
      unconfirmedRateRowCount: 0,
    });
  });

  it("counts rows quoting a legacy rate and cash collected outside this Trip", () => {
    const summary = summarizeTripReportRows([
      row("1"),
      row("2", {
        financials: { ...row("2").financials!, grossRate: 215_000, grossRateBasis: "legacy" },
        tripEvidence: { ...row("2").tripEvidence!, codReportedCents: null, codOutsideTrip: true },
      }),
    ]);
    expect(summary).toMatchObject({
      rowCount: 2,
      unconfirmedRateRowCount: 1,
      codRequiredCount: 2,
      codReportedCount: 1,
      // The other Trip's cash is NOT added to this Trip's collected total.
      codReportedCents: 0,
      codOutsideTripCount: 1,
    });
  });

  it("keeps unknown Trip compensation unknown instead of inventing $0", () => {
    const summary = summarizeTripReportRows([
      row("1", { trip: { ...trip, grossCents: null, payCents: null, contributionCents: null } }),
    ]);
    expect(summary).toMatchObject({
      grossCents: null,
      driverPayCents: null,
      contributionCents: null,
      grossPerMileCents: null,
      contributionPerMileCents: null,
    });
  });

  it("fails closed on duplicate Loads, mixed Trips, or corrupt evidence money", () => {
    expect(() => summarizeTripReportRows([row("1"), row("1")])).toThrow(/repeats Load/);
    expect(() => summarizeTripReportRows([
      row("1"),
      row("2", { trip: { ...trip, id: "trip-2" } }),
    ])).toThrow(/one exact Trip/);
    expect(() => summarizeTripReportRows([
      row("1", {
        tripEvidence: {
          ...row("seed").tripEvidence!,
          codReportedCents: Number.MAX_SAFE_INTEGER + 1,
        },
      }),
    ])).toThrow(/safe integer cents/);
  });

  it("exports authoritative Trip totals once, child rows separately, and null money as blank", () => {
    const rows = [row("1"), row("2")];
    const summary = summarizeTripReportRows(rows);
    const csv = tripReportCsv(
      { tripNumber: '=SUM("unsafe")' },
      tripReportPreset("profitability"),
      rows,
      summary
    );
    expect(csv).toContain(`Trip,${csvEscape('=SUM("unsafe")')}`);
    expect(csv.match(/Confirmed Trip gross,2506\.25/g)).toHaveLength(1);
    expect(csv).toContain("Confirmed contribution,751.87");
    expect(csv).toContain("Order ID,Broker,# Vehicles,Rate");

    const unknownRows = [
      row("1", { trip: { ...trip, grossCents: null, payCents: null, contributionCents: null } }),
    ];
    const unknown = tripReportCsv(
      { tripNumber: "TRIP-2041" },
      tripReportPreset("profitability"),
      unknownRows,
      summarizeTripReportRows(unknownRows)
    );
    expect(unknown).toContain("Confirmed Trip gross,\n");
    expect(unknown).not.toContain("Confirmed Trip gross,0.00");
  });

  it("exports every row rate with its basis, so a legacy rate cannot read as Trip money", () => {
    const rows = [
      row("1", {
        trip: { ...trip, grossCents: null, payCents: null, contributionCents: null },
        financials: { ...row("1").financials!, grossRate: 215_000, grossRateBasis: "legacy" },
      }),
    ];
    const csv = tripReportCsv(
      { tripNumber: "TRIP-000001" },
      tripReportPreset("profitability"),
      rows,
      summarizeTripReportRows(rows)
    );
    // Summary refuses the unconfirmed money…
    expect(csv).toContain("Confirmed Trip gross,\n");
    // …and the row that still quotes $2,150.00 says where that number came from.
    expect(csv).toContain("Order ID,Broker,# Vehicles,Rate,Rate basis");
    expect(csv).toContain("2150.00,Unconfirmed legacy rate");
    expect(csv).toContain("Loads on unconfirmed rates,1/1");
  });

  it("carries a degraded-money notice into the export instead of exporting silent blanks", () => {
    const rows = [row("1", { trip: { ...trip, grossCents: null, payCents: null, contributionCents: null } })];
    const csv = tripReportCsv(
      { tripNumber: "TRIP-000001" },
      tripReportPreset("profitability"),
      rows,
      summarizeTripReportRows(rows),
      ["Report Trip trip-1 compensation does not reconcile"]
    );
    expect(csv).toContain("Money notice,Report Trip trip-1 compensation does not reconcile");
  });

  it("reports COD collected outside this Trip as its own closeout line", () => {
    const rows = [row("1", {
      tripEvidence: { ...row("1").tripEvidence!, codReportedCents: null, codOutsideTrip: true },
    })];
    const csv = tripReportCsv(
      { tripNumber: "TRIP-000001" },
      tripReportPreset("closeout"),
      rows,
      summarizeTripReportRows(rows)
    );
    expect(csv).toContain("COD reports,0/1");
    expect(csv).toContain("COD collected outside this Trip,1");
    // Unknown money stays blank — never a collected $0.00.
    expect(csv).toContain("COD reported,\n");
  });

  it("exports a reported $0 COD as numeric 0.00 rather than a missing value", () => {
    const rows = [row("1")];
    const csv = tripReportCsv(
      { tripNumber: "TRIP-2041" },
      tripReportPreset("closeout"),
      rows,
      summarizeTripReportRows(rows)
    );
    expect(csv).toContain("COD reported,0.00");
  });
});
