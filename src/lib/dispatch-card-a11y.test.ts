import { describe, expect, it } from "vitest";
import { dispatchCardAccessibleSummary } from "./dispatch-card-a11y";

describe("dispatchCardAccessibleSummary", () => {
  it("carries the visible operational signals into the card name", () => {
    expect(
      dispatchCardAccessibleSummary(
        {
          id: "load-1",
          loadNumber: "HS-42",
          customerName: "Acme Auto",
          origin: "Dallas, TX",
          destination: "Miami, FL",
          status: "InTransit",
          paymentMethod: "COD",
          driverId: "driver-1",
          driver: { name: "Jordan Lee" },
          financials: { grossRate: 125000 },
        },
        "late",
        2
      )
    ).toBe(
      "Load HS-42. Acme Auto. Dallas, TX to Miami, FL. Status In Transit. Late. 2 vehicles. Payment COD. Gross $1,250.00. Driver Jordan Lee"
    );
  });

  it("announces canonical split-load compensation instead of legacy full-order gross", () => {
    const summary = dispatchCardAccessibleSummary(
      {
        id: "split-leg-2",
        loadNumber: "HS-42-B",
        customerName: "Acme Auto",
        origin: "Dallas, TX",
        destination: "Miami, FL",
        status: "InTransit",
        paymentMethod: "BILL",
        driverId: null,
        driver: null,
        financials: { grossRate: 100_000 },
        compensation: {
          allocatedGrossCents: 60_000,
          driverPayCents: 45_000,
          netProfitCents: 15_000,
          allocationStatus: "Confirmed",
        },
      },
      "none"
    );

    expect(summary).toContain("Gross $600.00");
    expect(summary).not.toContain("$1,000.00");
  });

  it("uses safe fallbacks and omits unavailable optional signals", () => {
    const summary = dispatchCardAccessibleSummary(
      {
        id: "load-fallback",
        loadNumber: null,
        customerName: "Acme Auto",
        origin: null,
        destination: null,
        status: "InTransit",
        paymentMethod: null,
        driverId: "driver-without-join",
        driver: null,
        financials: null,
        compensation: null,
      },
      "at-risk",
      1
    );

    expect(summary).toBe(
      "Load load-fallback. Acme Auto. unknown origin to unknown destination. Status In Transit. At risk. Driver assigned"
    );
    expect(summary).not.toContain("Payment");
    expect(summary).not.toContain("Gross");
    expect(summary).not.toContain("vehicles");
  });

  it.each([0, 1])(
    "omits plural vehicle detail for a card with %i vehicles",
    (vehicleCount) => {
      const summary = dispatchCardAccessibleSummary(
        {
          id: "load-vehicle-boundary",
          loadNumber: "HS-BOUNDARY",
          customerName: "Acme Auto",
          origin: "Dallas, TX",
          destination: "Miami, FL",
          status: "InTransit",
          paymentMethod: null,
          driverId: null,
          driver: null,
          financials: null,
        },
        "none",
        vehicleCount
      );

      expect(summary).not.toContain("vehicles");
      expect(summary).toContain("Driver unassigned");
    }
  );
});
