import { describe, expect, it } from "vitest";
import {
  formatTripDay,
  formatTripWindow,
  isTripDateDayWindow,
} from "./trip-date-labels";

describe("Trip date labels", () => {
  it("keeps a UTC date-day on the calendar day it names", () => {
    expect(formatTripDay("2026-08-24T00:00:00.000Z")).toBe("Mon, Aug 24");
  });

  it("fails closed for missing and invalid date values", () => {
    expect(formatTripDay(null)).toBe("Date not set");
    expect(formatTripDay("not-a-date")).toBe("Date not set");
    expect(formatTripWindow(null, null)).toBe("Date not set");
  });

  it("labels one-sided planning windows honestly", () => {
    expect(formatTripWindow("2026-08-24T00:00:00.000Z", null)).toBe("Mon, Aug 24");
    expect(formatTripWindow(null, "2026-08-25T23:59:59.999Z")).toBe("Through Tue, Aug 25");
  });

  it("collapses a same-day run to one readable day", () => {
    expect(formatTripWindow(
      "2026-08-24T00:00:00.000Z",
      "2026-08-24T23:59:59.999Z"
    )).toBe("Mon, Aug 24");
  });

  it("shows both dates for a multi-day run", () => {
    expect(formatTripWindow(
      "2026-08-24T00:00:00.000Z",
      "2026-08-25T23:59:59.999Z"
    )).toBe("Mon, Aug 24 – Tue, Aug 25");
  });

  it("distinguishes calendar-day windows from explicitly timed plans", () => {
    expect(isTripDateDayWindow(
      "2026-08-26T00:00:00.000Z",
      "2026-08-26T23:59:59.999Z"
    )).toBe(true);
    expect(isTripDateDayWindow(
      "2026-08-26T12:00:00.000Z",
      "2026-08-26T22:00:00.000Z"
    )).toBe(false);
    expect(isTripDateDayWindow("bad", "2026-08-26T23:59:59.999Z")).toBe(false);
  });
});
