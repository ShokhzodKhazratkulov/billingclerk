import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  frozenTripGrossCents,
  readStatementTripInputsTx,
  StatementTripSnapshotError,
} from "./statement-trip-read";

function source(overrides: Record<string, unknown> = {}) {
  return {
    kind: "trip",
    tripId: "trip-1",
    amountCents: 70_175,
    sourceSnapshot: {
      version: 1,
      tripCompensationId: "comp-1",
      tripNumber: "T-2041",
      completedAt: "2026-02-13T18:00:00.000Z",
      grossBasisCents: 250_625,
      driverPayCents: 70_175,
      contributionCents: 180_450,
      loads: [
        { loadId: "load-1", allocatedGrossCentsAtConfirm: 125_000 },
        { loadId: "load-2", allocatedGrossCentsAtConfirm: 125_625 },
      ],
      calculationSnapshot: {
        context: { vehicleCount: 8 },
        calculation: {
          grossBasisCents: 250_625,
          driverPayCents: 70_175,
          contributionCents: 180_450,
          components: [{ kind: "percentGross", amountCents: 70_175, percentBps: 2_800 }],
        },
      },
    },
    ...overrides,
  };
}

describe("statement Trip reads", () => {
  it("projects frozen money and basis with live immutable names and stop purposes", async () => {
    const tx = {
      trip: { findMany: vi.fn(async () => [{
        id: "trip-1",
        stops: [
          { purpose: "Pickup" },
          { purpose: "Pickup" },
          { purpose: "Delivery" },
        ],
      }]) },
      load: { findMany: vi.fn(async () => [
        { id: "load-1", loadNumber: "L-1001", customerName: "ACV" },
        { id: "load-2", loadNumber: "L-1002", customerName: "acv" },
      ]) },
    };

    const rows = await readStatementTripInputsTx(tx as never, "org-1", [source()]);

    expect(rows).toEqual([expect.objectContaining({
      tripNumber: "T-2041",
      grossCents: 250_625,
      driverEarningCents: 70_175,
      contributionCents: 180_450,
      payBasisLabel: "28% of Trip gross",
      vehicleCount: 8,
      pickupCount: 2,
      deliveryCount: 1,
      brokerCount: 1,
    })]);
    expect(rows[0].loads.map(({ loadNumber }) => loadNumber)).toEqual(["L-1001", "L-1002"]);
    expect(frozenTripGrossCents(source())).toBe(250_625);
  });

  it("fails closed instead of substituting driver pay for corrupt Trip gross", async () => {
    expect(() => frozenTripGrossCents(source({ amountCents: 1 }))).toThrow(
      StatementTripSnapshotError
    );
  });
});
