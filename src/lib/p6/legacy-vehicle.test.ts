import { describe, expect, it } from "vitest";
import { legacyVehicleRows, normalizeVin } from "./legacy-vehicle";

const emptyFields = {
  vehicleInfo: null,
  vin: null,
  vehicleType: null,
  vehicleColor: null,
  vehicleWeight: null,
  vehicleDimensions: null,
  vehicleLotNumber: null,
};

describe("legacyVehicleRows", () => {
  it("preserves one observed VIN and creates honest placeholders for a 3-car Load", () => {
    const rows = legacyVehicleRows(
      3,
      {
        ...emptyFields,
        vehicleInfo: "2024 Honda Accord",
        vin: " 1hgcm82633a004352 ",
      },
      false
    );

    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      position: 1,
      rawVin: " 1hgcm82633a004352 ",
      normalizedVin: "1HGCM82633A004352",
      source: "legacy-flat",
      needsReview: false,
    });
    expect(rows.slice(1)).toEqual([
      expect.objectContaining({
        position: 2,
        rawVin: null,
        vehicleInfo: null,
        source: "legacy-count-placeholder",
        needsReview: true,
      }),
      expect.objectContaining({
        position: 3,
        rawVin: null,
        vehicleInfo: null,
        source: "legacy-count-placeholder",
        needsReview: true,
      }),
    ]);
  });

  it("preserves invalid VIN text without manufacturing a canonical VIN", () => {
    const [row] = legacyVehicleRows(1, { ...emptyFields, vin: "partial-123" }, false);
    expect(row.rawVin).toBe("partial-123");
    expect(row.normalizedVin).toBeNull();
    expect(row.needsReview).toBe(true);
  });

  it("marks a detail-free first position as a placeholder", () => {
    expect(legacyVehicleRows(1, emptyFields, false)[0]).toMatchObject({
      source: "legacy-count-placeholder",
      needsReview: true,
    });
  });

  it.each([0, 13, 1.5, Number.NaN])("rejects an invalid count: %s", (count) => {
    expect(() => legacyVehicleRows(count, emptyFields, false)).toThrow(RangeError);
  });
});
describe("normalizeVin", () => {
  it("normalizes only full VINs", () => {
    expect(normalizeVin(" 1hgcm82633a004352 ")).toBe("1HGCM82633A004352");
    expect(normalizeVin("1HGCM82633I004352")).toBeNull();
    expect(normalizeVin(null)).toBeNull();
  });
});
