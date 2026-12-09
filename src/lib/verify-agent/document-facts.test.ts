import { describe, expect, it } from "vitest";
import { parseDocIdentity, parseDocVerification } from "./document-facts";

const VIN = "1HGCM82633A004352";

describe("parseDocIdentity", () => {
  it("pulls string identity fields from a well-formed snapshot", () => {
    expect(
      parseDocIdentity({
        vin: VIN,
        origin: "Dallas, TX",
        destination: "Phoenix, AZ",
        grossRate: 1200,
      })
    ).toEqual({
      parsedVin: VIN,
      parsedOrigin: "Dallas, TX",
      parsedDestination: "Phoenix, AZ",
    });
  });

  it.each([null, 42, [1, 2]])("returns all-null for a non-record (%j)", (value) => {
    expect(parseDocIdentity(value)).toEqual({
      parsedVin: null,
      parsedOrigin: null,
      parsedDestination: null,
    });
  });

  it("does not coerce non-string fields", () => {
    expect(parseDocIdentity({ vin: 12345, origin: "Dallas, TX", destination: null })).toEqual({
      parsedVin: null,
      parsedOrigin: "Dallas, TX",
      parsedDestination: null,
    });
  });
});

describe("parseDocVerification", () => {
  it("pulls literal verification booleans", () => {
    expect(parseDocVerification({ grossConfirmed: false, vinConfirmed: true })).toEqual({
      verifyGrossConfirmed: false,
      verifyVinConfirmed: true,
    });
  });

  it.each([null, 7, [true]])("returns both-null for a non-record (%j)", (value) => {
    expect(parseDocVerification(value)).toEqual({
      verifyGrossConfirmed: null,
      verifyVinConfirmed: null,
    });
  });

  it("preserves null and refuses non-boolean coercion", () => {
    expect(parseDocVerification({ grossConfirmed: null, vinConfirmed: false })).toEqual({
      verifyGrossConfirmed: null,
      verifyVinConfirmed: false,
    });
    expect(parseDocVerification({ grossConfirmed: "false", vinConfirmed: 1 })).toEqual({
      verifyGrossConfirmed: null,
      verifyVinConfirmed: null,
    });
  });
});
