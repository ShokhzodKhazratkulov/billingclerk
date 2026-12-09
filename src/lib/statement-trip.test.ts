import { describe, expect, it } from "vitest";
import { tripCompensationStatementDisplay } from "./statement-trip";

function snapshot(components: unknown[], vehicleCount = 8) {
  return { context: { vehicleCount }, calculation: { components } };
}

describe("tripCompensationStatementDisplay", () => {
  it("explains percent pay from frozen basis points", () => {
    expect(tripCompensationStatementDisplay(snapshot([
      { kind: "percentGross", amountCents: 70_175, percentBps: 2_800 },
    ]))).toEqual({ payBasisLabel: "28% of Trip gross", vehicleCount: 8 });
  });

  it("explains unit and hybrid bases without recomputing money", () => {
    expect(tripCompensationStatementDisplay(snapshot([
      { kind: "flatTrip", amountCents: 20_000, units: 1, rateCents: 20_000 },
      { kind: "vehicle", amountCents: 12_000, units: 3, rateCents: 4_000 },
      { kind: "stop", amountCents: 5_000, units: 5, rateCents: 1_000 },
    ], 3))?.payBasisLabel).toBe(
      "$200.00 per Trip + $40.00 × 3 vehicles + $10.00 × 5 stops"
    );
  });

  it("preserves fractional basis-point precision", () => {
    expect(tripCompensationStatementDisplay(snapshot([
      { kind: "percentGross", amountCents: 1, percentBps: 2_825 },
    ]))?.payBasisLabel).toBe("28.25% of Trip gross");
  });

  it("fails closed on malformed or empty frozen calculation data", () => {
    expect(tripCompensationStatementDisplay(null)).toBeNull();
    expect(tripCompensationStatementDisplay(snapshot([]))).toBeNull();
    expect(tripCompensationStatementDisplay(snapshot([
      { kind: "percentGross", amountCents: 1 },
    ]))).toBeNull();
    expect(tripCompensationStatementDisplay(snapshot([
      { kind: "vehicle", amountCents: 1, units: 1, rateCents: 1 },
    ], -1))).toBeNull();
  });
});
