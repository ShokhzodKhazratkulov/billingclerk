import { describe, expect, it } from "vitest";
import {
  canEditOrderVehicles,
  normalizeVehicleCollection,
  normalizeVin,
  vehicleVinClaims,
} from "@/lib/p6/vehicle-contract";

describe("normalizeVehicleCollection", () => {
  it("preserves three distinct Vehicles in order", () => {
    const rows = normalizeVehicleCollection({
      source: "ocr",
      declaredVehicleCount: 3,
      vehicles: [
        { vehicleInfo: "2024 Honda Accord", vin: "1HGCM82633A004352" },
        { vehicleInfo: "2023 Ford F-150", vin: "1FTFW1E50PFA00001" },
        { vehicleInfo: "2022 Tesla Model 3", vin: "5YJ3E1EA7NF000001" },
      ],
    });

    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.position)).toEqual([1, 2, 3]);
    expect(rows.map((row) => row.normalizedVin)).toEqual([
      "1HGCM82633A004352",
      "1FTFW1E50PFA00001",
      "5YJ3E1EA7NF000001",
    ]);
    expect(rows.every((row) => !row.needsReview)).toBe(true);
  });

  it("appends honest placeholders when declared count exceeds details", () => {
    const rows = normalizeVehicleCollection({
      source: "ocr",
      declaredVehicleCount: 3,
      vehicles: [{ vehicleInfo: "Honda", vin: "1HGCM82633A004352" }],
    });

    expect(rows).toHaveLength(3);
    expect(rows[0].needsReview).toBe(true);
    expect(rows.slice(1)).toEqual([
      expect.objectContaining({ position: 2, rawVin: null, source: "legacy-count-placeholder", needsReview: true }),
      expect.objectContaining({ position: 3, rawVin: null, source: "legacy-count-placeholder", needsReview: true }),
    ]);
  });

  it("never truncates details when declared count is too small", () => {
    const rows = normalizeVehicleCollection({
      source: "ocr",
      declaredVehicleCount: 1,
      vehicles: [{ vehicleInfo: "A" }, { vehicleInfo: "B" }],
    });

    expect(rows.map((row) => row.vehicleInfo)).toEqual(["A", "B"]);
    expect(rows.every((row) => row.needsReview)).toBe(true);
  });

  it("preserves duplicate VIN observations without canonicalizing either", () => {
    const rows = normalizeVehicleCollection({
      source: "ocr",
      vehicles: [
        { vehicleInfo: "A", vin: "1hgcm82633a004352" },
        { vehicleInfo: "B", vin: "1HGCM82633A004352" },
      ],
    });

    expect(rows.map((row) => row.rawVin)).toEqual(["1hgcm82633a004352", "1HGCM82633A004352"]);
    expect(rows.map((row) => row.normalizedVin)).toEqual([null, null]);
    expect(rows.every((row) => row.needsReview)).toBe(true);
  });

  it("rejects invalid or over-limit counts instead of clamping", () => {
    expect(() => normalizeVehicleCollection({ source: "manual", vehicles: [], declaredVehicleCount: 0 })).toThrow();
    expect(() => normalizeVehicleCollection({ source: "manual", vehicles: [], declaredVehicleCount: 13 })).toThrow();
    expect(() => normalizeVehicleCollection({ source: "manual", vehicles: [], declaredVehicleCount: "three" })).toThrow();
  });
});

describe("Vehicle helpers", () => {
  it("mirrors the governed collection editor role gate", () => {
    for (const role of ["owner", "admin", "dispatcher"])
      expect(canEditOrderVehicles(role)).toBe(true);
    for (const role of ["accountant", "driver", "readonly", undefined])
      expect(canEditOrderVehicles(role)).toBe(false);
  });

  it("normalizes only canonical VINs", () => {
    expect(normalizeVin(" 1hgcm82633a004352 ")).toBe("1HGCM82633A004352");
    expect(normalizeVin("1HGCM82633I004352")).toBeNull();
  });

  it("returns v2 VIN claims rather than the legacy alias", () => {
    expect(vehicleVinClaims({
      legacyVin: "LEGACY",
      vehicles: [{ vin: "VIN-1" }, { rawVin: "VIN-2" }, {}],
    })).toEqual(["VIN-1", "VIN-2", null]);
  });
});
