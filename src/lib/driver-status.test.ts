import { describe, it, expect } from "vitest";
import { isActiveDriver } from "./driver-status";

describe("isActiveDriver", () => {
  it("Active status → true", () => {
    expect(isActiveDriver({ status: "Active" })).toBe(true);
  });

  it("Inactive status → false", () => {
    expect(isActiveDriver({ status: "Inactive" })).toBe(false);
  });

  // null/undefined = legacy row predating the status field = treated as active.
  it("undefined status → true (legacy row)", () => {
    expect(isActiveDriver({})).toBe(true);
    expect(isActiveDriver({ status: undefined })).toBe(true);
  });

  it("null status → true (legacy row)", () => {
    expect(isActiveDriver({ status: null })).toBe(true);
  });
});
