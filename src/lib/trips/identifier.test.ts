import { describe, expect, it } from "vitest";
import { formatTripNumber, parseTripIdentifier } from "./identifier";

describe("Trip identifier shapes", () => {
  it("recognizes every code the generator can emit, including past six digits", () => {
    for (const sequence of [1, 2, 999_999, 1_000_000, 12_345_678]) {
      const code = formatTripNumber(sequence);
      expect(parseTripIdentifier(code)).toEqual({ kind: "tripNumber", value: code });
    }
    expect(formatTripNumber(2)).toBe("TRIP-000002");
  });

  it("normalizes a hand-typed code to the stored upper-case form", () => {
    expect(parseTripIdentifier("  trip-000002 ")).toEqual({
      kind: "tripNumber",
      value: "TRIP-000002",
    });
  });

  it("leaves every non-code identifier on the row-id path", () => {
    for (const value of [
      "1a78292d-6f4c-4a0e-9d0f-2b1c3d4e5f60",
      "clx0trip000000000000000000",
      "trip-1",
      "TRIP-12345",
      "TRIP-",
      "TRIP-000002-extra",
      "%TRIP-000002",
    ]) {
      expect(parseTripIdentifier(value)).toEqual({ kind: "id", value: value.trim() });
    }
  });
});
