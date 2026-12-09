import { describe, expect, it } from "vitest";
import { normalizeEndpoint, normalizeVin } from "./checks";

const VIN = "1HGCM82633A004352";

describe("normalizeVin", () => {
  it("normalizes an exact full VIN", () => {
    expect(normalizeVin("1hgcm8-2633 a004352")).toBe(VIN);
    expect(normalizeVin(VIN)).toBe(VIN);
  });

  it.each([null, undefined, "", "   ", "1HGCM8263", "1-H-G-C-M-8"])(
    "treats absent, blank, and short values as absent: %s",
    (value) => expect(normalizeVin(value)).toBeNull()
  );

  it.each(["1HGCM82633A", "M82633A004352", "1HGCM82633A00435"])(
    "treats a partial 11–16 character OCR read as absent: %s",
    (value) => expect(normalizeVin(value)).toBeNull()
  );

  it("rejects a value longer than 17 characters", () => {
    expect(normalizeVin("1HGCM82633A0043521")).toBeNull();
  });
});

describe("normalizeEndpoint", () => {
  it.each([
    ["  Dallas ,  TX ", { city: "dallas", state: "tx" }],
    ["San   Antonio, TX", { city: "san antonio", state: "tx" }],
    ["Phoenix", { city: "phoenix", state: null }],
    ["Dallas,", { city: "dallas", state: null }],
    [", TX", { city: "tx", state: null }],
  ] as const)("normalizes %s", (value, expected) => {
    expect(normalizeEndpoint(value)).toEqual(expected);
  });

  it.each([null, undefined, "", "   "])("treats absent or blank as absent: %s", (value) => {
    expect(normalizeEndpoint(value)).toBeNull();
  });
});
