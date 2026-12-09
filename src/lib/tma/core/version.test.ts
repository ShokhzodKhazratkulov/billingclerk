import { describe, expect, it } from "vitest";
import { isVersionAtLeast, parseVersion } from "@/lib/tma/core/version";
import { TMA_MIN_VERSION } from "@/lib/tma/core/capabilities";

describe("parseVersion", () => {
  it("splits dotted versions into numeric segments", () => {
    expect(parseVersion("7.10")).toEqual([7, 10]);
    expect(parseVersion("9.0")).toEqual([9, 0]);
    expect(parseVersion("6")).toEqual([6]);
  });

  it("degrades malformed input to zero rather than throwing", () => {
    expect(parseVersion("")).toEqual([0]);
    expect(parseVersion("abc")).toEqual([0]);
    expect(parseVersion("8.x")).toEqual([8, 0]);
    expect(parseVersion("-1.5")).toEqual([0, 5]);
    expect(parseVersion(undefined as unknown as string)).toEqual([0]);
  });
});

describe("isVersionAtLeast", () => {
  it("compares segments numerically, not lexicographically", () => {
    // The whole reason this module exists: string comparison puts "7.10"
    // BELOW "7.9", which would silently disable SecondaryButton (gated at
    // exactly 7.10) on every client between 7.10 and 7.99.
    expect(isVersionAtLeast("7.10", "7.9")).toBe(true);
    expect(isVersionAtLeast("7.9", "7.10")).toBe(false);
    expect("7.10" > "7.9").toBe(false); // pins the trap this guards against
  });

  it("treats absent trailing segments as zero", () => {
    expect(isVersionAtLeast("8", "8.0")).toBe(true);
    expect(isVersionAtLeast("8.0", "8")).toBe(true);
    expect(isVersionAtLeast("8.0.1", "8.0")).toBe(true);
    expect(isVersionAtLeast("8.0", "8.0.1")).toBe(false);
  });

  it("handles equality and ordinary ordering", () => {
    expect(isVersionAtLeast("9.0", "9.0")).toBe(true);
    expect(isVersionAtLeast("9.1", "9.0")).toBe(true);
    expect(isVersionAtLeast("6.1", "9.0")).toBe(false);
  });

  it("reports no support for an unknown host version", () => {
    for (const required of Object.values(TMA_MIN_VERSION)) {
      expect(isVersionAtLeast("", required)).toBe(false);
    }
  });

  it("gates every declared feature correctly on a 9.1 client", () => {
    for (const required of Object.values(TMA_MIN_VERSION)) {
      expect(isVersionAtLeast("9.1", required)).toBe(true);
    }
  });

  it("gates the 9.0 storage APIs off on an 8.0 client", () => {
    expect(isVersionAtLeast("8.0", TMA_MIN_VERSION.deviceStorage)).toBe(false);
    expect(isVersionAtLeast("8.0", TMA_MIN_VERSION.secureStorage)).toBe(false);
    expect(isVersionAtLeast("8.0", TMA_MIN_VERSION.hideKeyboard)).toBe(false);
    expect(isVersionAtLeast("8.0", TMA_MIN_VERSION.downloadFile)).toBe(true);
    expect(isVersionAtLeast("8.0", TMA_MIN_VERSION.secondaryButton)).toBe(true);
  });

  it("gates SecondaryButton on the exact 7.10 boundary", () => {
    expect(isVersionAtLeast("7.9", TMA_MIN_VERSION.secondaryButton)).toBe(false);
    expect(isVersionAtLeast("7.10", TMA_MIN_VERSION.secondaryButton)).toBe(true);
    expect(isVersionAtLeast("7.11", TMA_MIN_VERSION.secondaryButton)).toBe(true);
  });
});
