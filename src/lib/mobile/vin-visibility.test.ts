import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { vinLastSix } from "@/lib/mobile/vin-visibility";

describe("full VIN reaches every role", () => {
  it("emits the VIN unconditionally, with no role branch left in the serializer", () => {
    const route = readFileSync(
      "src/app/api/mobile/v1/loads/route.ts",
      "utf8"
    );
    // The driver needs 17 characters to match a gate pass, a bill of lading and
    // a damage claim. Withholding them belongs to ONE surface — the capture
    // sheet — not to the wire, and certainly not to a role. A reintroduced
    // ternary here is how it would quietly come back.
    expect(route).toContain("vin: row.vin,");
    expect(route).toContain("rawVin: vehicle.rawVin,");
    expect(route).not.toMatch(/\bcanSeeFullVin\b/);
    expect(route).not.toMatch(/vin:\s*\w+\s*\?/);
    expect(route).not.toMatch(/rawVin:\s*\w+\s*\?/);
  });
});

describe("vinLastSix", () => {
  it("returns the serial portion of a clean VIN", () => {
    expect(vinLastSix("1G1ZD5ST8LF051234")).toBe("051234");
  });

  it("ignores separators so a hyphenated VIN yields the same six characters", () => {
    expect(vinLastSix("1G1ZD5ST8LF-051 234")).toBe("051234");
    expect(vinLastSix("1g1zd5st8lf051234")).toBe("051234");
  });

  it("has nothing to show for an absent or too-short VIN", () => {
    expect(vinLastSix(null)).toBeNull();
    expect(vinLastSix(undefined)).toBeNull();
    expect(vinLastSix("")).toBeNull();
    expect(vinLastSix("12345")).toBeNull();
    expect(vinLastSix("--- --")).toBeNull();
  });

  it("shows exactly six when there are exactly six", () => {
    expect(vinLastSix("051234")).toBe("051234");
  });
});
