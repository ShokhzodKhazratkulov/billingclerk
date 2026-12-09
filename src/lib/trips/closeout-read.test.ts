import { describe, expect, it } from "vitest";
import { summarizeTripCloseout } from "./closeout-read";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "trip-1",
    actualMiles: 412,
    movements: [{ id: "movement-1", loadId: "load-1", status: "Delivered" }],
    ptiInspections: [],
    tripLoads: [{
      loadId: "load-1",
      load: {
        loadNumber: "L-100",
        paymentMethod: "COD",
        codCollection: { amountCents: 80_000, tripId: "trip-1" },
        inspections: [{ id: "inspection-1" }],
        operationsExceptions: [],
      },
    }],
    ...overrides,
  };
}

/** The same fixture with the load's COD report scoped somewhere else. */
function rowWithCodScope(codTripId: string | null) {
  return row({
    tripLoads: [{
      loadId: "load-1",
      load: {
        loadNumber: "L-100",
        paymentMethod: "COD",
        codCollection: { amountCents: 80_000, tripId: codTripId },
        inspections: [{ id: "inspection-1" }],
        operationsExceptions: [],
      },
    }],
  });
}

describe("Trip closeout summary", () => {
  it("keeps external driver attestation separate from actual documents and honors exact vehicle waivers", () => {
    const policy = { mode: "external", version: 1, providerId: "carpool", requiredPhases: ["Pickup", "Delivery"],
      source: "load", externalReference: null, resolvedAt: "2026-09-11T12:00:00Z" };
    const result = summarizeTripCloseout(row({ tripLoads: [{ loadId: "load-1", load: {
      id: "load-1", loadNumber: "L-100", vin: null, driverId: "driver-1", cargoInspectionPolicy: policy,
      paymentMethod: "ACH", codCollection: null, inspections: [], documents: [],
      assignedVehicles: [
        { id: "v1", rawVin: null, normalizedVin: null, vehicleInfo: "Car 1" },
        { id: "v2", rawVin: null, normalizedVin: null, vehicleInfo: "Car 2" },
      ],
      externalInspectionAttestations: [{ id: "a1", driverId: "driver-1", providerId: "carpool", policyVersion: 1,
        response: "submitted", reason: null, vehicleIdentities: [{ id: "v1", vin: null }] }],
      operationsExceptions: [{ id: "waiver-2", category: "Inspection", severity: "Low", summary: "Car 2 waived",
        status: "Resolved", waivedAt: new Date(), vehicleId: "v2", vehicleVin: null, vehicleLabel: "Car 2" }],
    } }] }) as never);
    expect(result.hardBlockers).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].message).toContain("actual BOL or proof of delivery");
    expect(result.missingDocumentLoadIds).toEqual(["load-1"]);
  });
  it("reports a clean, measured COD closeout without inventing money", () => {
    expect(summarizeTripCloseout(row() as never)).toEqual({
      hardBlockers: [],
      warnings: [],
      actualMiles: 412,
      cod: { requiredCount: 1, reportedCount: 1, reportedCents: 80_000 },
      missingDocumentLoadIds: [],
    });
  });

  it("separates non-overridable freight/safety blockers from review warnings", () => {
    const result = summarizeTripCloseout(row({
      actualMiles: null,
      movements: [{ id: "movement-1", loadId: "load-1", status: "PickedUp" }],
      ptiInspections: [{ id: "pti-1", defects: [{ id: "defect-1" }] }],
      tripLoads: [{
        loadId: "load-1",
        load: {
          loadNumber: "L-100",
          paymentMethod: "COD",
          codCollection: null,
          inspections: [],
          operationsExceptions: [
            { id: "safety-1", category: "Safety", severity: "High", summary: "Brake concern", status: "Open" },
            { id: "delay-1", category: "Delay", severity: "Medium", summary: "Late paperwork", status: "Open" },
          ],
        },
      }],
    }) as never);
    expect(result.hardBlockers.map(({ code }) => code)).toEqual([
      "movement_incomplete",
      "safety_exception",
      "out_of_service_pti",
    ]);
    expect(result.warnings.map(({ code }) => code)).toEqual([
      "missing_delivery_evidence",
      "missing_cod_report",
      "open_exception",
      "missing_actual_miles",
    ]);
    expect(result.cod.reportedCents).toBeNull();
    expect(result.missingDocumentLoadIds).toEqual(["load-1"]);
  });

  /**
   * A CodCollection is Load-grain and carries its own delivery authority, which
   * survives a Load moving Trips (@@unique([orgId, loadId])). Counting it
   * unscoped credited this Trip with another Trip's cash AND silenced the
   * report obligation — and complete.ts persists this summary as the permanent
   * completion artifact. The mobile custody gate already requires
   * codCollection.tripId === tripId; this read now speaks the same language.
   */
  it("excludes another Trip's COD cash and warns instead of counting it as reported", () => {
    const result = summarizeTripCloseout(rowWithCodScope("trip-other") as never);
    expect(result.cod).toEqual({ requiredCount: 1, reportedCount: 0, reportedCents: null });
    expect(result.warnings.map(({ code }) => code)).toEqual(["cod_report_outside_trip"]);
    expect(result.warnings[0]).toMatchObject({ loadId: "load-1", loadNumber: "L-100" });
    expect(result.hardBlockers).toEqual([]);
  });

  it("treats a Direct (all-null scope) COD report the same way — not this Trip's cash", () => {
    const result = summarizeTripCloseout(rowWithCodScope(null) as never);
    expect(result.cod).toEqual({ requiredCount: 1, reportedCount: 0, reportedCents: null });
    expect(result.warnings.map(({ code }) => code)).toEqual(["cod_report_outside_trip"]);
  });

  it("still names a truly absent report as missing, not as an outside-Trip report", () => {
    const result = summarizeTripCloseout(row({
      tripLoads: [{
        loadId: "load-1",
        load: {
          loadNumber: "L-100",
          paymentMethod: "COD",
          codCollection: null,
          inspections: [{ id: "inspection-1" }],
          operationsExceptions: [],
        },
      }],
    }) as never);
    expect(result.warnings.map(({ code }) => code)).toEqual(["missing_cod_report"]);
  });
});
