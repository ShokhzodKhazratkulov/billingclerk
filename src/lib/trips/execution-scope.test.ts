import { describe, expect, it } from "vitest";
import { isTripExecutedLoad } from "./execution-scope";

describe("isTripExecutedLoad", () => {
  it("recognizes the canonical Trip id returned by GET /api/loads", () => {
    expect(isTripExecutedLoad({ tripId: "trip_1" })).toBe(true);
  });

  it("recognizes the compatibility equipment marker", () => {
    expect(isTripExecutedLoad({ equipmentSource: "trip" })).toBe(true);
  });

  it("does not turn blank or direct markers into Trip execution", () => {
    expect(isTripExecutedLoad({ tripId: "  ", equipmentSource: "driver" })).toBe(false);
    expect(isTripExecutedLoad({})).toBe(false);
  });
});
