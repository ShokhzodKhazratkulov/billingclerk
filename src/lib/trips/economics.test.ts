import { describe, expect, it } from "vitest";
import { MoneyError } from "../money";
import { calculateTripEconomics, tripGrossByLoad, tripGrossCents } from "./economics";
import type { TripMoneyLoad } from "./types";

const load = (id: string, grossCents: number): TripMoneyLoad => ({
  id,
  compensation: { allocationStatus: "Confirmed", allocatedGrossCents: grossCents },
});

describe("trip economics", () => {
  it("sums only canonical confirmed LoadCompensation cents", () => {
    const loads = [load("L1", 60_000), load("L2", 39_153)];
    expect(tripGrossByLoad(loads)).toEqual([
      { loadId: "L1", grossCents: 60_000 },
      { loadId: "L2", grossCents: 39_153 },
    ]);
    expect(tripGrossCents(loads)).toBe(99_153);
  });

  it.each([
    { id: "missing" },
    { id: "null", compensation: null },
    { id: "draft", compensation: { allocationStatus: "Draft", allocatedGrossCents: 1 } },
    { id: "null-money", compensation: { allocationStatus: "Confirmed", allocatedGrossCents: null } },
    { id: "float", compensation: { allocationStatus: "Confirmed", allocatedGrossCents: 1.5 } },
    { id: "negative", compensation: { allocationStatus: "Confirmed", allocatedGrossCents: -1 } },
  ] satisfies TripMoneyLoad[])("throws instead of inventing zero for %j", (badLoad) => {
    expect(() => tripGrossCents([badLoad])).toThrow(MoneyError);
  });

  it("refuses duplicate load membership and unsafe totals", () => {
    expect(() => tripGrossCents([load("same", 1), load("same", 1)])).toThrow(MoneyError);
    expect(() =>
      tripGrossCents([load("large", Number.MAX_SAFE_INTEGER), load("extra", 1)])
    ).toThrow(MoneyError);
  });

  it("returns signed contribution, including a valid loss-making guaranteed rate", () => {
    expect(calculateTripEconomics([load("L1", 90_000)], 120_000)).toEqual({
      grossCents: 90_000,
      grossByLoad: [{ loadId: "L1", grossCents: 90_000 }],
      driverPayCents: 120_000,
      contributionCents: -30_000,
    });
  });

  it.each([-1, 1.5, Number.MAX_VALUE])("refuses invalid driver pay %s", (driverPayCents) => {
    expect(() => calculateTripEconomics([load("L1", 90_000)], driverPayCents)).toThrow(
      MoneyError
    );
  });
});
