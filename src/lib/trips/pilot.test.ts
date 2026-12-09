import { describe, expect, it } from "vitest";
import { evaluateTripPilotGate } from "./pilot";

const start = new Date("2026-07-01T12:00:00.000Z");

describe("Trip pilot kill gate", () => {
  it("cannot pass before 28 full days even when every threshold is met", () => {
    expect(evaluateTripPilotGate({
      windowStart: start,
      now: new Date("2026-07-20T12:00:00.000Z"),
      measurements: {
        medianLoadsPerTrip: 4,
        multiLoadDriverDays: 10,
        tripDriverDays: 8,
        tripBoardUserDays: 10,
        dispatchWeekUserDays: 2,
      },
    }).status).toBe("collecting");
  });

  it("passes only after the window with all three owner thresholds", () => {
    const summary = evaluateTripPilotGate({
      windowStart: start,
      now: new Date("2026-07-30T12:00:00.000Z"),
      measurements: {
        medianLoadsPerTrip: 3,
        multiLoadDriverDays: 20,
        tripDriverDays: 10,
        tripBoardUserDays: 14,
        dispatchWeekUserDays: 13,
      },
    });
    expect(summary.status).toBe("pass");
    expect(summary.adoption).toBe(0.5);
    expect(summary.failures).toEqual([]);
  });

  it("aborts on low density, low adoption, or more Week than Trip user-days", () => {
    const summary = evaluateTripPilotGate({
      windowStart: start,
      now: new Date("2026-07-30T12:00:00.000Z"),
      measurements: {
        medianLoadsPerTrip: 2,
        multiLoadDriverDays: 10,
        tripDriverDays: 4,
        tripBoardUserDays: 3,
        dispatchWeekUserDays: 4,
      },
    });
    expect(summary.status).toBe("abort");
    expect(summary.failures).toEqual(["median_loads", "adoption", "week_board_reversion"]);
  });

  it("treats an empty window as no usage, never a numeric zero", () => {
    const summary = evaluateTripPilotGate({
      windowStart: start,
      now: new Date("2026-07-30T12:00:00.000Z"),
      measurements: {
        medianLoadsPerTrip: null,
        multiLoadDriverDays: 0,
        tripDriverDays: 0,
        tripBoardUserDays: 1,
        dispatchWeekUserDays: 0,
      },
    });
    expect(summary.status).toBe("abort");
    expect(summary.adoption).toBeNull();
    expect(summary.failures).toEqual(["no_usage"]);
  });
});
