import { describe, expect, it } from "vitest";
import { HAULSPAN_IDENTITY, productPageTitle } from "./identity";

describe("Haulspan public identity", () => {
  it("pins the owner-approved naming architecture", () => {
    expect(HAULSPAN_IDENTITY).toEqual({
      masterBrand: "Haulspan",
      webProductName: "Haulspan Command",
      descriptor: "Car-haul operations",
      tagline: "Every vehicle, from pickup to payment.",
      endorsement: "by Exadot",
      distributor: "Exadot LLC",
    });
  });

  it("builds one consistent web document title", () => {
    expect(productPageTitle("Dispatch")).toBe("Dispatch · Haulspan Command");
  });
});
