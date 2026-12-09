import { describe, expect, it } from "vitest";
import {
  REGISTER_CSV_HEADER,
  dotRecordableDisplay,
  occurredDisplay,
  preventabilityDisplay,
  registerWindowStart,
  resolveRegisterWindow,
} from "./register-view";

describe("accident register view", () => {
  it("renders legal states without inventing an adjudication", () => {
    expect(preventabilityDisplay(null)).toBe("Not adjudicated");
    expect(dotRecordableDisplay({ fatalities: 0, injuries: 0, towAway: false, operatedOnPublicRoadInCommerce: null, excludedActivityOnly: null })).toBe("Not recordable");
    expect(dotRecordableDisplay({ fatalities: 0, injuries: 1, towAway: false, operatedOnPublicRoadInCommerce: null, excludedActivityOnly: null })).toBe("Needs review");
    expect(dotRecordableDisplay({ fatalities: 0, injuries: 1, towAway: false, operatedOnPublicRoadInCommerce: true, excludedActivityOnly: false })).toBe("DOT recordable");
    expect(dotRecordableDisplay({ fatalities: 0, injuries: 1, towAway: false, operatedOnPublicRoadInCommerce: false, excludedActivityOnly: false })).toBe("Not recordable");
  });

  it("renders the reported day and optional local time", () => {
    expect(occurredDisplay({ occurredOn: "2026-08-30T00:00:00.000Z", occurredTime: null })).toBe("8/30/2026");
    expect(occurredDisplay({ occurredOn: "2026-08-30T00:00:00.000Z", occurredTime: "21:04" })).toBe("8/30/2026 21:04");
  });

  it("keeps the §390.15 columns first", () => {
    expect(REGISTER_CSV_HEADER.slice(0, 5)).toEqual([
      "Register #",
      "Date of accident",
      "Time (local, as reported)",
      "City",
      "State",
    ]);
  });

  it("uses UTC calendar-year retention rather than 365-day math", () => {
    expect(registerWindowStart(new Date("2028-02-29T23:00:00Z")).toISOString()).toBe("2025-03-01T00:00:00.000Z");
    expect(resolveRegisterWindow(new Date("2028-03-01T10:00:00Z"), "2028-03-02", "2028-03-01")).toBeNull();
  });
});
