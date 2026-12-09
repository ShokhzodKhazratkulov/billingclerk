import { describe, expect, it } from "vitest";
import {
  normalizeTripFilterDay,
  TRIP_FILTER_MAX_DAY,
  TRIP_FILTER_MIN_DAY,
  tripFilterDay,
  tripFilterDayNotice,
  tripFilterEndIso,
  tripFilterStartIso,
} from "./filter-dates";

describe("Trip list date-day filters", () => {
  it("converts an inclusive UTC day without local-time drift", () => {
    expect(tripFilterStartIso("2026-08-21")).toBe("2026-08-21T00:00:00.000Z");
    expect(tripFilterEndIso("2026-08-21")).toBe("2026-08-21T23:59:59.999Z");
  });

  it("refuses malformed and impossible date-days", () => {
    expect(tripFilterStartIso("2026-02-30")).toBeUndefined();
    expect(tripFilterEndIso("not-a-date")).toBeUndefined();
    expect(tripFilterEndIso(null)).toBeUndefined();
  });
});

describe("Trip board filter-day boundary", () => {
  it("accepts a plausible day and says nothing", () => {
    const state = normalizeTripFilterDay("2026-08-25");
    expect(state).toEqual({ kind: "accepted", day: "2026-08-25" });
    expect(tripFilterDay(state)).toBe("2026-08-25");
    expect(tripFilterDayNotice(state, "Starts on or after")).toBeNull();
  });

  it("clamps the partial-year date a native date input emits, and shows the clamp", () => {
    // The live defect: typing "2026" produced /trips?from=0002-08-26, which
    // parsed to nothing and silently dropped the bound.
    const state = normalizeTripFilterDay("0002-08-26");
    expect(state).toEqual({
      kind: "clamped",
      day: TRIP_FILTER_MIN_DAY,
      requested: "0002-08-26",
    });
    expect(tripFilterDay(state)).toBe(TRIP_FILTER_MIN_DAY);
    expect(tripFilterStartIso(tripFilterDay(state))).toBe("2000-01-01T00:00:00.000Z");
    const notice = tripFilterDayNotice(state, "Starts on or after");
    expect(notice).toContain("0002-08-26");
    expect(notice).toContain(TRIP_FILTER_MIN_DAY);
  });

  it("clamps an implausible far-future year to the top of the range", () => {
    const state = normalizeTripFilterDay("9999-12-31");
    expect(state).toEqual({
      kind: "clamped",
      day: TRIP_FILTER_MAX_DAY,
      requested: "9999-12-31",
    });
    expect(tripFilterEndIso(tripFilterDay(state))).toBe("2100-12-31T23:59:59.999Z");
    expect(tripFilterDayNotice(state, "Starts on or before")).toContain(TRIP_FILTER_MAX_DAY);
  });

  it("clamps a year that parses but predates the range", () => {
    // 0202-08-26 IS a valid Date, so it slipped through as a real bound that
    // matched every Trip ever planned.
    const state = normalizeTripFilterDay("0202-08-26");
    expect(state).toMatchObject({ kind: "clamped", day: TRIP_FILTER_MIN_DAY });
  });

  it("rejects an impossible calendar day and says the bound is not applied", () => {
    const state = normalizeTripFilterDay("2026-02-30");
    expect(state).toEqual({ kind: "rejected", requested: "2026-02-30" });
    expect(tripFilterDay(state)).toBeNull();
    expect(tripFilterDayNotice(state, "Starts on or after")).toContain("not applied");
  });

  it("rejects free text without pretending to filter", () => {
    const state = normalizeTripFilterDay("not-a-date");
    expect(state).toEqual({ kind: "rejected", requested: "not-a-date" });
    expect(tripFilterStartIso(tripFilterDay(state))).toBeUndefined();
  });

  it("treats an absent or blank parameter as no filter at all", () => {
    for (const raw of [null, undefined, "", "   "]) {
      const state = normalizeTripFilterDay(raw);
      expect(state).toEqual({ kind: "unset" });
      expect(tripFilterDay(state)).toBeNull();
      expect(tripFilterDayNotice(state, "Starts on or after")).toBeNull();
    }
  });

  it("treats a deep-linked URL param exactly like a typed value", () => {
    const url = new URL("https://example.test/trips?from=0002-08-26&to=9999-01-01");
    expect(normalizeTripFilterDay(url.searchParams.get("from")))
      .toEqual(normalizeTripFilterDay("0002-08-26"));
    expect(normalizeTripFilterDay(url.searchParams.get("to")))
      .toEqual(normalizeTripFilterDay("9999-01-01"));
  });
});
