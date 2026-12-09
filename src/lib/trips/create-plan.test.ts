import { describe, expect, it } from "vitest";
import {
  isTripDateDayWindow,
  planTripTiming,
  tripTimingDraftFromPlan,
} from "./create-plan";

describe("flexible Trip timing plan", () => {
  it("preserves a calendar day as an inclusive UTC date-day", () => {
    expect(planTripTiming({
      mode: "day",
      day: "2026-08-24",
      startLocal: "",
      endLocal: "",
    })).toEqual({
      ok: true,
      plannedStartAt: "2026-08-24T00:00:00.000Z",
      plannedEndAt: "2026-08-24T23:59:59.999Z",
    });
  });

  it("creates a genuinely unscheduled shell without invented dates", () => {
    expect(planTripTiming({
      mode: "later",
      day: "",
      startLocal: "",
      endLocal: "",
    })).toEqual({ ok: true, plannedStartAt: null, plannedEndAt: null });
  });

  it("supports an exact open-ended start and rejects reversed windows", () => {
    const openEnded = planTripTiming({
      mode: "exact",
      day: "",
      startLocal: "2026-08-24T08:30",
      endLocal: "",
    });
    expect(openEnded.ok && openEnded.plannedStartAt).toMatch(/^2026-08-24T/);
    expect(openEnded.ok && openEnded.plannedEndAt).toBeNull();

    expect(planTripTiming({
      mode: "exact",
      day: "",
      startLocal: "2026-08-24T10:00",
      endLocal: "2026-08-24T09:00",
    })).toMatchObject({ ok: false, field: "endLocal" });
  });

  it("refuses impossible calendar and local-time values", () => {
    expect(planTripTiming({
      mode: "day",
      day: "2026-02-30",
      startLocal: "",
      endLocal: "",
    })).toMatchObject({ ok: false, field: "day" });
    expect(planTripTiming({
      mode: "exact",
      day: "",
      startLocal: "2026-08-24T25:00",
      endLocal: "",
    })).toMatchObject({ ok: false, field: "startLocal" });
  });

  it("reconstructs date-day, exact, and unscheduled editing modes", () => {
    expect(isTripDateDayWindow(
      "2026-08-26T00:00:00.000Z",
      "2026-08-26T23:59:59.999Z"
    )).toBe(true);
    expect(tripTimingDraftFromPlan(
      "2026-08-26T00:00:00.000Z",
      "2026-08-26T23:59:59.999Z",
      "2026-08-24"
    )).toEqual({ mode: "day", day: "2026-08-26", startLocal: "", endLocal: "" });
    expect(tripTimingDraftFromPlan(null, null, "2026-08-24")).toEqual({
      mode: "later",
      day: "2026-08-24",
      startLocal: "",
      endLocal: "",
    });

    const exact = tripTimingDraftFromPlan(
      "2026-08-26T13:30:00.000Z",
      "2026-08-26T21:00:00.000Z",
      "2026-08-24"
    );
    expect(exact.mode).toBe("exact");
    expect(planTripTiming(exact)).toEqual({
      ok: true,
      plannedStartAt: "2026-08-26T13:30:00.000Z",
      plannedEndAt: "2026-08-26T21:00:00.000Z",
    });
  });
});
