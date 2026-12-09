import { describe, it, expect } from "vitest";
import {
  computePreset,
  computeAllPresets,
  toDayString,
  PRESET_ORDER,
} from "./date-presets";

describe("toDayString", () => {
  it("emits the UTC calendar day, not the local one", () => {
    // 23:30 UTC on Jul 1 is still Jul 1 in UTC even though a host at UTC+2
    // would call it Jul 2 locally. UTC components keep it Jul 1.
    expect(toDayString(new Date("2026-07-01T23:30:00Z"))).toBe("2026-07-01");
    expect(toDayString(new Date("2026-07-01T00:30:00Z"))).toBe("2026-07-01");
  });
});

describe("computePreset — week boundaries (ISO Mon–Sun)", () => {
  it("this-week spans Monday..Sunday containing now", () => {
    // 2026-07-01 is a Wednesday. ISO week = Mon Jun 29 .. Sun Jul 5.
    const r = computePreset("this-week", new Date("2026-07-01T12:00:00Z"));
    expect(r).toEqual({ from: "2026-06-29", to: "2026-07-05" });
  });
  it("this-week when now IS Monday keeps that Monday as the start", () => {
    // 2026-06-29 is a Monday.
    const r = computePreset("this-week", new Date("2026-06-29T00:00:00Z"));
    expect(r).toEqual({ from: "2026-06-29", to: "2026-07-05" });
  });
  it("this-week when now IS Sunday still uses the same Mon..Sun week", () => {
    // 2026-07-05 is a Sunday — must not roll into the next week.
    const r = computePreset("this-week", new Date("2026-07-05T23:00:00Z"));
    expect(r).toEqual({ from: "2026-06-29", to: "2026-07-05" });
  });
  it("last-week is the seven days before this-week", () => {
    const r = computePreset("last-week", new Date("2026-07-01T12:00:00Z"));
    expect(r).toEqual({ from: "2026-06-22", to: "2026-06-28" });
  });
});

describe("computePreset — month boundaries", () => {
  it("this-month spans the 1st..last day", () => {
    const r = computePreset("this-month", new Date("2026-07-15T12:00:00Z"));
    expect(r).toEqual({ from: "2026-07-01", to: "2026-07-31" });
  });
  it("this-month handles February in a leap year (2028)", () => {
    const r = computePreset("this-month", new Date("2028-02-10T12:00:00Z"));
    expect(r).toEqual({ from: "2028-02-01", to: "2028-02-29" });
  });
  it("last-month rolls the year back across January", () => {
    const r = computePreset("last-month", new Date("2026-01-15T12:00:00Z"));
    expect(r).toEqual({ from: "2025-12-01", to: "2025-12-31" });
  });
});

describe("computePreset — rolling ranges", () => {
  it("last-30-days is inclusive of today (30 calendar days)", () => {
    const r = computePreset("last-30-days", new Date("2026-07-01T12:00:00Z"));
    expect(r).toEqual({ from: "2026-06-02", to: "2026-07-01" });
  });
  it("ytd runs Jan 1..today", () => {
    const r = computePreset("ytd", new Date("2026-07-01T12:00:00Z"));
    expect(r).toEqual({ from: "2026-01-01", to: "2026-07-01" });
  });
});

describe("computePreset — TZ-offset invariance (no day drift)", () => {
  // The same wall-clock day observed from different offsets, expressed as the
  // corresponding UTC instant. Because presets read UTC components, the
  // *stored* UTC day of `now` is what matters — these assertions pin that a
  // late-evening instant does not slip the boundary into the next UTC day.
  it("23:59Z stays within the same UTC week", () => {
    // 2026-07-01T23:59Z is still Wed Jul 1 in UTC → same week as noon.
    const late = computePreset("this-week", new Date("2026-07-01T23:59:59Z"));
    const noon = computePreset("this-week", new Date("2026-07-01T12:00:00Z"));
    expect(late).toEqual(noon);
  });
  it("00:00Z start-of-day matches the same UTC day's month range", () => {
    const midnight = computePreset("this-month", new Date("2026-07-01T00:00:00Z"));
    expect(midnight).toEqual({ from: "2026-07-01", to: "2026-07-31" });
  });
  it("last-30-days boundary uses the UTC day of now, not local", () => {
    // At UTC midnight exactly, today is Jul 1 → window ends Jul 1.
    const r = computePreset("last-30-days", new Date("2026-07-01T00:00:00Z"));
    expect(r.to).toBe("2026-07-01");
    expect(r.from).toBe("2026-06-02");
  });
});

describe("computeAllPresets", () => {
  it("returns every preset in display order with labels", () => {
    const all = computeAllPresets(new Date("2026-07-01T12:00:00Z"));
    expect(all.map((p) => p.id)).toEqual([...PRESET_ORDER]);
    expect(all[0].label).toBe("This week");
    expect(all[0].range).toEqual({ from: "2026-06-29", to: "2026-07-05" });
  });
});
