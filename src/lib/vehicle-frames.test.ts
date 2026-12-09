import { describe, it, expect } from "vitest";
import { frameBodyTypeFor, clampNorm, FRAME_VIEWS } from "./vehicle-frames";
import { FRAME_VIEW_LIST } from "./inspection-shared";

describe("frameBodyTypeFor — vehicleType → schematic body silhouette", () => {
  const cases: [string | null | undefined, string][] = [
    [null, "sedan"],
    [undefined, "sedan"],
    ["", "sedan"],
    ["Sedan", "sedan"],
    ["4-door sedan", "sedan"],
    ["Coupe", "sedan"], // no match → default
    ["SUV", "suv"],
    ["suv", "suv"],
    ["Sport Utility Vehicle", "suv"],
    ["Pickup", "pickup"],
    ["Pickup Truck", "pickup"],
    ["Truck", "pickup"],
    ["Semi Truck", "pickup"], // contains "truck" — heuristic, documented tradeoff
    ["Van", "van"],
    ["Minivan", "van"],
    ["Cargo Van", "van"],
    ["VAN", "van"], // case-insensitive
  ];

  it.each(cases)("%s → %s", (input, expected) => {
    expect(frameBodyTypeFor(input)).toBe(expected);
  });

  it("SUV takes priority when both suv and truck-ish tokens could theoretically appear", () => {
    // Ordering sanity: suv check runs before pickup/van checks in the heuristic.
    expect(frameBodyTypeFor("SUV Truck")).toBe("suv");
  });
});

describe("clampNorm — marker coordinate clamp", () => {
  it("clamps into the safe placeable range [0.02, 0.98]", () => {
    expect(clampNorm(0)).toBe(0.02);
    expect(clampNorm(1)).toBe(0.98);
    expect(clampNorm(-5)).toBe(0.02);
    expect(clampNorm(5)).toBe(0.98);
  });

  it("passes through values already inside the range unchanged", () => {
    expect(clampNorm(0.5)).toBe(0.5);
    expect(clampNorm(0.02)).toBe(0.02);
    expect(clampNorm(0.98)).toBe(0.98);
  });

  it("non-finite input falls back to the center (0.5), never throws", () => {
    expect(clampNorm(NaN)).toBe(0.5);
    expect(clampNorm(Infinity)).toBe(0.5);
    expect(clampNorm(-Infinity)).toBe(0.5);
  });
});

describe("FRAME_VIEWS — display list stays in lockstep with the shared value list", () => {
  it("covers exactly the 5 canonical views, in the SD/Ship.Cars display order", () => {
    expect(FRAME_VIEWS.map((v) => v.value)).toEqual(FRAME_VIEW_LIST);
    expect(FRAME_VIEWS.map((v) => v.value)).toEqual(["left", "right", "front", "rear", "top"]);
  });

  it("every view has a non-empty display label", () => {
    for (const v of FRAME_VIEWS) {
      expect(v.label.length).toBeGreaterThan(0);
    }
  });
});
