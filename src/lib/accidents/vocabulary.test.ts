import { describe, expect, it } from "vitest";
import {
  ACCIDENT_NUMBER_PATTERN,
  OCCURRED_TIME_RE,
  formatAccidentNumber,
} from "./vocabulary";

describe("accident vocabulary", () => {
  it("formats and recognizes accident numbers", () => {
    const number = formatAccidentNumber(2026, 7);
    expect(number).toBe("ACC-2026-0007");
    expect(ACCIDENT_NUMBER_PATTERN.test(number)).toBe(true);
    expect(ACCIDENT_NUMBER_PATTERN.test("ACC-26-7")).toBe(false);
  });

  it.each([
    ["00:00", true],
    ["23:59", true],
    ["24:00", false],
    ["9:05", false],
    ["09:60", false],
  ])("validates reported local time %s", (value, accepted) => {
    expect(OCCURRED_TIME_RE.test(value)).toBe(accepted);
  });
});
