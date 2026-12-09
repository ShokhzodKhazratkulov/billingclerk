import { describe, it, expect } from "vitest";
import { safeEqual, bearerMatches } from "./timing-safe";

describe("safeEqual", () => {
  it("true for identical strings", () => {
    expect(safeEqual("s3cret-key", "s3cret-key")).toBe(true);
  });
  it("false for different strings (incl. different lengths)", () => {
    expect(safeEqual("secret", "secrey")).toBe(false);
    expect(safeEqual("secret", "secretlonger")).toBe(false);
    expect(safeEqual("", "x")).toBe(false);
  });
  it("false (never throws) on null/undefined", () => {
    expect(safeEqual(null, "x")).toBe(false);
    expect(safeEqual("x", undefined)).toBe(false);
    expect(safeEqual(null, null)).toBe(false);
  });
});

describe("bearerMatches", () => {
  it("true when the Bearer token matches", () => {
    expect(bearerMatches("Bearer abc123", "abc123")).toBe(true);
  });
  it("false on wrong token, missing prefix, or missing inputs", () => {
    expect(bearerMatches("Bearer abc123", "wrong")).toBe(false);
    expect(bearerMatches("abc123", "abc123")).toBe(false); // no "Bearer " prefix
    expect(bearerMatches(null, "abc123")).toBe(false);
    expect(bearerMatches("Bearer abc123", null)).toBe(false);
  });
});
