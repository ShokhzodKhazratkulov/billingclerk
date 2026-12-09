import { describe, expect, it } from "vitest";
import { evidenceDateAppearsInSource } from "./evidence-date";

describe("evidenceDateAppearsInSource", () => {
  it("accepts common numeric and named dates only with the full year", () => {
    expect(evidenceDateAppearsInSource("2026-07-09", "Payment date: 7/9/2026")).toBe(true);
    expect(evidenceDateAppearsInSource("2026-07-09", "Paid Jul 09, 2026")).toBe(true);
    expect(evidenceDateAppearsInSource("2026-07-09", "Paid 9 July 2026")).toBe(true);
  });

  it("refuses a missing-year timestamp instead of inventing the year", () => {
    expect(evidenceDateAppearsInSource("2024-07-09", "Payment time Jul 09, 03:32 PM")).toBe(false);
  });

  it("never decodes a date from an RBUS reference", () => {
    const source = "Invoice number RBUS-2607-0003-532; Payment time Jul 09, 03:32 PM";
    expect(evidenceDateAppearsInSource("2024-07-09", source)).toBe(false);
    expect(evidenceDateAppearsInSource("2026-07-09", source)).toBe(false);
  });

  it("does not accept an ISO-shaped substring inside an identifier", () => {
    expect(evidenceDateAppearsInSource("2026-07-09", "REF-X-2026-07-09-Z")).toBe(false);
  });
});
