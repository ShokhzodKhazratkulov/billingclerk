import { describe, expect, it } from "vitest";
import { parseCargoVinSnapshot } from "./cargo-snapshot";

describe("cargo VIN snapshot", () => {
  it("accepts the stored evidence shape", () => {
    expect(
      parseCargoVinSnapshot(
        [{ vehicleId: "v1", vin: "VIN1", label: null, position: 0 }],
        "a1"
      )
    ).toEqual([{ vehicleId: "v1", vin: "VIN1", label: null, position: 0 }]);
  });

  it.each([
    {},
    [{ vehicleId: "v1", vin: "VIN1", label: null }],
    [{ vehicleId: "v1", vin: 4, label: null, position: 0 }],
  ])("fails loudly for corrupt evidence %#", (value) => {
    expect(() => parseCargoVinSnapshot(value, "a1")).toThrow(
      "invalid cargo VIN snapshot"
    );
  });
});
