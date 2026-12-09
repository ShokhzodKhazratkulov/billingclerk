import { describe, it, expect } from "vitest";
import {
  REPORT_FIELDS,
  FIELD_BY_KEY,
  resolveFields,
  rowsToCsv,
  summaryToCsv,
  formatMonthLabel,
  displayedSummaryDims,
  type ReportRow,
  type SummaryGroup,
} from "./report-fields";

const row = (over: Partial<ReportRow> = {}): ReportRow => ({
  id: "l1", loadNumber: "L-100", status: "Delivered", origin: "LA, CA", destination: "PHX, AZ",
  vehicleInfo: "2024 Tesla Model 3", vin: "VIN123", vehicleCount: 1,
  pickupDate: "2026-06-01T12:00:00.000Z", deliveryDate: "2026-06-03T12:00:00.000Z",
  createdAt: "2026-05-30T08:00:00.000Z", paymentTerms: "Net 30", customerName: "TMC",
  driver: { name: "Jack Johns" },
  customer: { name: "TMC Logistics", mcNumber: "MC123", email: "ar@tmc.com", phone: "555-1212" },
  trip: null,
  tripEvidence: null,
  financials: { grossRate: 330000, grossRateBasis: "confirmed", driverPay: 297000, netProfit: 33000, invoiceStatus: "Invoiced", invoiceNumber: "INV-1", dueDate: "2026-07-03T00:00:00.000Z", paidDate: null },
  ...over,
});

describe("report field registry", () => {
  it("every field has a unique key and a working accessor", () => {
    const keys = REPORT_FIELDS.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length); // no dup keys
    const r = row();
    for (const f of REPORT_FIELDS) expect(() => f.get(r)).not.toThrow();
    expect(FIELD_BY_KEY["rate"].get(r)).toBe(330000); // money returns raw cents
    expect(FIELD_BY_KEY["broker"].get(r)).toBe("TMC Logistics"); // FK name beats denormalized
  });

  it("broker falls back to denormalized customerName when no customer relation", () => {
    expect(FIELD_BY_KEY["broker"].get(row({ customer: null }))).toBe("TMC");
  });

  it("resolveFields keeps order and drops unknown keys", () => {
    const fs = resolveFields(["rate", "NOPE", "broker"]);
    expect(fs.map((f) => f.key)).toEqual(["rate", "broker"]);
  });

  it("ships every backed Trip field on the 2026-02-13 reference run", () => {
    const reference = row({
      trip: {
        id: "trip-reference",
        number: "T-2041",
        status: "Completed",
        driverName: "Reference Driver",
        truck: "T-12",
        trailer: "R-9",
        plannedMiles: 1_009,
        actualMiles: 1_015,
        stopCount: 11,
        loadCount: 8,
        vehicleCount: 8,
        grossCents: 250_625,
        payCents: 175_438,
        contributionCents: 75_187,
      },
    });
    const keys = [
      "tripNumber",
      "tripStatus",
      "tripDriver",
      "tripTruck",
      "tripTrailer",
      "tripPlannedMiles",
      "tripActualMiles",
      "tripStops",
      "tripLoads",
      "tripVehicles",
      "tripGross",
      "tripPay",
      "tripContribution",
    ];
    expect(keys.map((key) => FIELD_BY_KEY[key].get(reference))).not.toContain(null);
  });

  it("keeps COD $0 distinct from a missing report in evidence fields", () => {
    const evidence = row({
      tripEvidence: {
        movementCount: 2,
        deliveredMovementCount: 1,
        completedInspectionCount: 1,
        documentCount: 3,
        openExceptionCount: 2,
        codRequired: true,
        codReportedCents: 0,
        codOutsideTrip: false,
        codAmountUnverified: false,
      },
    });
    expect(FIELD_BY_KEY.tripMovementProgress.get(evidence)).toBe("1/2");
    expect(FIELD_BY_KEY.tripDeliveryEvidence.get(evidence)).toBe("Missing");
    expect(FIELD_BY_KEY.tripCodStatus.get(evidence)).toBe("Reported");
    expect(FIELD_BY_KEY.tripCodCollected.get(evidence)).toBe(0);
    expect(FIELD_BY_KEY.tripDeliveryEvidence.get(row({
      tripEvidence: { ...evidence.tripEvidence!, completedInspectionCount: 2 },
    }))).toBe("Complete");
  });

  it("names cash collected outside this Trip instead of calling it a missing report", () => {
    const base = {
      movementCount: 1,
      deliveredMovementCount: 1,
      completedInspectionCount: 1,
      documentCount: 0,
      openExceptionCount: 0,
      codRequired: true,
      codReportedCents: null,
      codOutsideTrip: false,
      codAmountUnverified: false,
    };
    expect(FIELD_BY_KEY.tripCodStatus.get(row({ tripEvidence: base }))).toBe("Missing");
    expect(FIELD_BY_KEY.tripCodStatus.get(row({
      tripEvidence: { ...base, codOutsideTrip: true },
    }))).toBe("Collected outside this Trip");
    // …and its money is NOT claimed as this Trip's collection.
    expect(FIELD_BY_KEY.tripCodCollected.get(row({
      tripEvidence: { ...base, codOutsideTrip: true },
    }))).toBeNull();
  });

  it("never calls a driver's report Missing because its amount failed validation", () => {
    const unverified = {
      movementCount: 1,
      deliveredMovementCount: 1,
      completedInspectionCount: 1,
      documentCount: 0,
      openExceptionCount: 0,
      codRequired: true,
      codReportedCents: null,
      codOutsideTrip: false,
      codAmountUnverified: true,
    };
    expect(FIELD_BY_KEY.tripCodStatus.get(row({ tripEvidence: unverified })))
      .toBe("Reported — amount unverified");
    // The amount stays unknown; only the report's existence is asserted.
    expect(FIELD_BY_KEY.tripCodCollected.get(row({ tripEvidence: unverified }))).toBeNull();
  });

  it("declares whether a Rate is a Confirmed allocation or a legacy fallback", () => {
    expect(FIELD_BY_KEY.rateBasis.get(row())).toBe("Confirmed allocation");
    expect(FIELD_BY_KEY.rateBasis.get(row({
      financials: { ...row().financials!, grossRateBasis: "legacy" },
    }))).toBe("Unconfirmed legacy rate");
    expect(FIELD_BY_KEY.rateBasis.get(row({
      financials: { ...row().financials!, grossRate: null, grossRateBasis: null },
    }))).toBeNull();
  });
});

describe("rowsToCsv", () => {
  it("emits money as plain decimal dollars (cents/100), not cents or formatted", () => {
    const csv = rowsToCsv(resolveFields(["broker", "rate"]), [row()]);
    const lines = csv.split("\n");
    expect(lines[0]).toBe("Broker,Rate");
    expect(lines[1]).toBe("TMC Logistics,3300.00"); // 330000 cents → 3300.00 dollars
  });

  it("quotes/escapes cells containing comma, quote, or newline (RFC-4180)", () => {
    const csv = rowsToCsv(resolveFields(["origin"]), [row({ origin: 'Reno, NV "downtown"' })]);
    expect(csv.split("\n")[1]).toBe('"Reno, NV ""downtown"""');
  });

  it("renders null money/fields as empty cells, never NaN or 'null'", () => {
    const csv = rowsToCsv(resolveFields(["rate", "paidDate"]), [row({ financials: null })]);
    expect(csv.split("\n")[1]).toBe(","); // both empty
  });

  it("neutralizes CSV formula-injection in text cells (broker name etc), not money", () => {
    const evil = '=HYPERLINK("http://evil","Click")';
    const csv = rowsToCsv(resolveFields(["broker", "rate"]), [
      row({ customer: { name: evil, mcNumber: null, email: null, phone: null } }),
    ]);
    const cells = csv.split("\n")[1];
    // text formula-lead → prefixed with apostrophe, then RFC-4180 quoted (has a comma)
    expect(cells).toContain(`"'=HYPERLINK(""http://evil"",""Click"")"`);
    // money stays a bare numeric string (no apostrophe) so spreadsheets sum it
    expect(cells.endsWith(",3300.00")).toBe(true);
  });

  it("guards every formula-lead char (= + - @) and a leading tab", () => {
    for (const lead of ["=1", "+1", "-1", "@x", "\t1"]) {
      const csv = rowsToCsv(resolveFields(["broker"]), [
        row({ customer: { name: lead, mcNumber: null, email: null, phone: null } }),
      ]);
      expect(csv.split("\n")[1].startsWith("'") || csv.split("\n")[1].startsWith('"\'')).toBe(true);
    }
  });
});

describe("formatMonthLabel (P-C.2)", () => {
  it("renders a first-of-month day-string as 'Mon YYYY'", () => {
    expect(formatMonthLabel("2026-01-01")).toBe("Jan 2026");
    expect(formatMonthLabel("2026-12-01")).toBe("Dec 2026");
  });
  it("passes non-date input through unchanged", () => {
    expect(formatMonthLabel(undefined)).toBe("");
    expect(formatMonthLabel("Delivered")).toBe("Delivered");
  });
});

describe("summaryToCsv (P-C.2)", () => {
  const g = (over: Partial<SummaryGroup> = {}): SummaryGroup => ({
    grossCents: 500000, driverPayCents: 350000, netCents: 150000, loadCount: 7, ...over,
  });

  it("headers = dim labels + money + Loads; money as summable decimals", () => {
    const csv = summaryToCsv(["month", "customer"], [g({ month: "2026-01-01", customer: "Acme" })]);
    const [header, row1] = csv.split("\n");
    expect(header).toBe(
      "Month,Customer,Direct-load gross,Direct-load carrier pay,Direct-load contribution,Direct loads"
    );
    // Month rendered "Jan 2026"; money as plain decimals (no $), count as integer.
    expect(row1).toBe("Jan 2026,Acme,5000.00,3500.00,1500.00,7");
  });

  it("formula-guards a text dim cell that starts with = (CSV injection)", () => {
    const csv = summaryToCsv(["customer"], [g({ customer: "=HYPERLINK(\"http://evil\")" })]);
    const row1 = csv.split("\n")[1];
    // The dangerous leading = is neutralized with an apostrophe (and the cell is
    // quoted because it contains a comma/quote).
    expect(row1.startsWith("'") || row1.startsWith('"\'')).toBe(true);
  });

  it("money is NOT formula-guarded (stays numeric/summable)", () => {
    const csv = summaryToCsv(["status"], [g({ status: "Delivered" })]);
    expect(csv.split("\n")[1]).toBe("Delivered,5000.00,3500.00,1500.00,7");
  });
});

describe("displayedSummaryDims (FIX C — label follows the RAN dims, not the live picks)", () => {
  it("prefers the dims that produced the rendered results", () => {
    // Ran a month summary, then flipped the select to driver without re-running:
    // the preview still shows month groups, so month must win the label.
    expect(displayedSummaryDims(["month"], ["driver"])).toEqual(["month"]);
    expect(displayedSummaryDims(["month", "customer"], ["driver"])).toEqual(["month", "customer"]);
  });
  it("falls back to the live picks before any run (no results yet)", () => {
    expect(displayedSummaryDims(undefined, ["driver"])).toEqual(["driver"]);
    expect(displayedSummaryDims(null, ["month", "status"])).toEqual(["month", "status"]);
  });
});
