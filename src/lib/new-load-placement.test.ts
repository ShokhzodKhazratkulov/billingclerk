import { describe, expect, it } from "vitest";
import { toDayStringUTC } from "./date-utils";
import { classifyNewLoadPlacement } from "./new-load-placement";

const openMonday = new Date("2026-07-13T00:00:00Z");

describe("new load placement from an open week", () => {
  it("reproduces the off-week discoverability case and supplies its jump week", () => {
    const result = classifyNewLoadPlacement("2026-07-22T18:00:00Z", openMonday);
    expect(result.kind).toBe("other-week");
    if (result.kind === "other-week") expect(toDayStringUTC(result.weekMonday)).toBe("2026-07-20");
  });

  it.each([null, "", "garbage"])("routes an undated or invalid pickup to the holding area", (pickupDate) => {
    expect(classifyNewLoadPlacement(pickupDate, openMonday)).toEqual({ kind: "holding" });
  });

  it.each(["2026-07-13T23:59:59Z", "2026-07-19T23:59:59Z"])("keeps an in-week UTC day visible", (pickupDate) => {
    expect(classifyNewLoadPlacement(pickupDate, openMonday)).toEqual({ kind: "visible" });
  });
});
