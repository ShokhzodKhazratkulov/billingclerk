import { describe, expect, it } from "vitest";
import { deriveScheduleStatus, needsAttention, pickLatestReading } from "./schedules-derive";

const NOW = new Date("2026-09-07T15:00:00Z");

describe("preventive-maintenance due state (the ONE derivation)", () => {
  it("days: on schedule / due soon inside 30 days / overdue past the date", () => {
    const base = { intervalMiles: null, intervalDays: 180, lastServiceOdometer: null };
    expect(deriveScheduleStatus({ ...base, lastServiceOn: "2026-06-01" }, null, NOW)).toMatchObject({ state: "ok", dueOn: "2026-11-28", daysRemaining: 82 });
    expect(deriveScheduleStatus({ ...base, lastServiceOn: "2026-03-20" }, null, NOW)).toMatchObject({ state: "due-soon", dueOn: "2026-09-16", daysRemaining: 9 });
    expect(deriveScheduleStatus({ ...base, lastServiceOn: "2026-02-01" }, null, NOW)).toMatchObject({ state: "overdue", daysRemaining: -38 });
  });
  it("miles: needs a reading; within 1,000 mi is due soon; past it overdue", () => {
    const base = { intervalMiles: 25_000, intervalDays: null, lastServiceOn: null, lastServiceOdometer: 100_000 };
    expect(deriveScheduleStatus(base, null, NOW)).toMatchObject({ state: "unknown", dueAtMiles: 125_000, milesRemaining: null });
    expect(deriveScheduleStatus(base, { miles: 120_000, asOf: "2026-09-06", source: "dvir" }, NOW)).toMatchObject({ state: "ok", milesRemaining: 5_000 });
    expect(deriveScheduleStatus(base, { miles: 124_500, asOf: "2026-09-06", source: "dvir" }, NOW)).toMatchObject({ state: "due-soon", milesRemaining: 500 });
    expect(deriveScheduleStatus(base, { miles: 126_000, asOf: "2026-09-06", source: "work-order" }, NOW)).toMatchObject({ state: "overdue", milesRemaining: -1_000 });
  });
  it("both intervals: the worse one wins", () => {
    const s = { intervalMiles: 25_000, intervalDays: 365, lastServiceOn: "2026-08-01", lastServiceOdometer: 100_000 };
    expect(deriveScheduleStatus(s, { miles: 126_000, asOf: "2026-09-06", source: "dvir" }, NOW).state).toBe("overdue");
    expect(deriveScheduleStatus(s, { miles: 110_000, asOf: "2026-09-06", source: "dvir" }, NOW).state).toBe("ok");
  });
  it("no baseline at all is unknown, never ok", () => {
    expect(deriveScheduleStatus({ intervalMiles: 25_000, intervalDays: 180, lastServiceOn: null, lastServiceOdometer: null }, { miles: 5, asOf: "2026-09-06", source: "typed" }, NOW).state).toBe("unknown");
    expect(needsAttention("unknown")).toBe(false);
    expect(needsAttention("due-soon")).toBe(true);
  });
  it("the newest reading wins; same day: work order > DVIR > typed", () => {
    expect(pickLatestReading([
      { miles: 100, asOf: "2026-09-01", source: "work-order" },
      { miles: 200, asOf: "2026-09-05", source: "typed" },
      { miles: 150, asOf: "2026-09-05", source: "dvir" },
    ])).toEqual({ miles: 150, asOf: "2026-09-05", source: "dvir" });
    expect(pickLatestReading([{ miles: 1, asOf: "2026-09-05", source: "typed" }, { miles: 2, asOf: "2026-09-05", source: "work-order" }])?.source).toBe("work-order");
    expect(pickLatestReading([])).toBeNull();
  });
});
