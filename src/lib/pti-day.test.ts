import { describe, it, expect } from "vitest";
import {
  clampPtiDurationSec,
  computePtiStreak,
  currentPtiShiftDay,
  isPtiFlaggedQuick,
  isValidPtiShiftDate,
  ptiShiftDate,
  PTI_QUICK_THRESHOLD_SEC,
} from "./pti-day";

describe("ptiShiftDate", () => {
  it("derives UTC midnight from completedAt when no override given", () => {
    const completedAt = new Date("2026-08-05T23:59:00.000Z");
    expect(ptiShiftDate(completedAt).toISOString()).toBe("2026-08-05T00:00:00.000Z");
  });

  it("uses the explicit override when supplied (graveyard-shift PTI)", () => {
    const completedAt = new Date("2026-08-06T00:15:00.000Z"); // just after midnight
    const override = new Date("2026-08-05T00:00:00.000Z"); // "yesterday's" shift
    expect(ptiShiftDate(completedAt, override).toISOString()).toBe("2026-08-05T00:00:00.000Z");
  });

  it("null override behaves the same as no override", () => {
    const completedAt = new Date("2026-08-05T12:00:00.000Z");
    expect(ptiShiftDate(completedAt, null).toISOString()).toBe(
      ptiShiftDate(completedAt).toISOString()
    );
  });
});

describe("clampPtiDurationSec", () => {
  it("computes a normal elapsed duration", () => {
    const started = new Date("2026-08-05T08:00:00.000Z");
    const completed = new Date("2026-08-05T08:05:00.000Z");
    expect(clampPtiDurationSec(started, completed)).toBe(300);
  });

  it("clamps a negative delta (clock skew / reordering) to 0", () => {
    const started = new Date("2026-08-05T08:05:00.000Z");
    const completed = new Date("2026-08-05T08:00:00.000Z");
    expect(clampPtiDurationSec(started, completed)).toBe(0);
  });

  it("clamps an absurdly long delta (a resumed stale draft) to 86400", () => {
    const started = new Date("2026-08-01T00:00:00.000Z");
    const completed = new Date("2026-08-05T00:00:00.000Z"); // 4 days later
    expect(clampPtiDurationSec(started, completed)).toBe(86_400);
  });

  it("zero elapsed time is a valid duration", () => {
    const t = new Date("2026-08-05T08:00:00.000Z");
    expect(clampPtiDurationSec(t, t)).toBe(0);
  });
});

describe("isPtiFlaggedQuick", () => {
  it("flags anything strictly under the threshold", () => {
    expect(isPtiFlaggedQuick(0)).toBe(true);
    expect(isPtiFlaggedQuick(59)).toBe(true);
  });

  it("does not flag at or above the threshold", () => {
    expect(isPtiFlaggedQuick(PTI_QUICK_THRESHOLD_SEC)).toBe(false);
    expect(isPtiFlaggedQuick(120)).toBe(false);
  });
});

describe("computePtiStreak — Set-of-days, never a positional array walk", () => {
  const today = new Date("2026-08-05T15:00:00.000Z"); // Wednesday

  it("counts a simple 3-day run ending today", () => {
    const days = new Set(["2026-08-03", "2026-08-04", "2026-08-05"]);
    expect(computePtiStreak(days, today)).toBe(3);
  });

  it("a gap breaks the streak before it", () => {
    const days = new Set(["2026-08-01", "2026-08-04", "2026-08-05"]);
    expect(computePtiStreak(days, today)).toBe(2);
  });

  it("two SAME-DAY records (PreTrip + PostTrip) do not double-count or break the streak", () => {
    // A Set already collapses the duplicate day string — this proves the
    // caller-supplied Set shape is sufficient (no positional-array bug).
    const days = new Set(["2026-08-04", "2026-08-05"]);
    expect(computePtiStreak(days, today)).toBe(2);
  });

  it("UTC boundary: a completion at 23:59 UTC counts for that UTC day, not the next", () => {
    const lateToday = new Date("2026-08-05T23:59:00.000Z");
    const days = new Set(["2026-08-05"]);
    expect(computePtiStreak(days, lateToday)).toBe(1);
  });

  it("grace: today has no PTI yet, but yesterday's chain is intact", () => {
    const days = new Set(["2026-08-03", "2026-08-04"]); // nothing for 08-05 (today)
    expect(computePtiStreak(days, today)).toBe(2);
  });

  it("no grace once TWO consecutive days (today + yesterday) are both missing", () => {
    const days = new Set(["2026-08-02", "2026-08-03"]); // nothing for 08-04 or 08-05
    expect(computePtiStreak(days, today)).toBe(0);
  });

  it("empty set is a zero streak", () => {
    expect(computePtiStreak(new Set(), today)).toBe(0);
  });

  it("a single far-future day (relative to today) does not seed a false streak", () => {
    const days = new Set(["2026-09-01"]);
    expect(computePtiStreak(days, today)).toBe(0);
  });
});

describe("isValidPtiShiftDate (review #328 F1 — the compliance-day window)", () => {
  const receivedAt = new Date("2026-08-06T15:30:00.000Z");

  it("accepts the server-receipt UTC day", () => {
    expect(isValidPtiShiftDate(new Date("2026-08-06T00:00:00.000Z"), receivedAt)).toBe(true);
  });

  it("accepts the day before (graveyard-shift case)", () => {
    expect(isValidPtiShiftDate(new Date("2026-08-05T00:00:00.000Z"), receivedAt)).toBe(true);
  });

  it("rejects two days back — backdating a DVIR record is a falsified compliance artifact", () => {
    expect(isValidPtiShiftDate(new Date("2026-08-04T00:00:00.000Z"), receivedAt)).toBe(false);
  });

  it("rejects a future day — streaks cannot be pre-fabricated", () => {
    expect(isValidPtiShiftDate(new Date("2026-08-07T00:00:00.000Z"), receivedAt)).toBe(false);
  });

  it("rejects an Invalid Date instead of letting NaN reach the row", () => {
    expect(isValidPtiShiftDate(new Date("2026-13-45T00:00:00.000Z"), receivedAt)).toBe(false);
  });

  it("rejects a non-midnight same-day value (callers must snap via ptiShiftDate first)", () => {
    expect(isValidPtiShiftDate(new Date("2026-08-06T15:30:00.000Z"), receivedAt)).toBe(false);
  });

  it("uses the driver's local day at the UTC-midnight boundary", () => {
    const justAfterUtcMidnight = new Date("2026-08-13T02:00:00.000Z");
    expect(currentPtiShiftDay(justAfterUtcMidnight, "America/New_York")).toBe("2026-08-12");
    expect(
      isValidPtiShiftDate(
        new Date("2026-08-12T00:00:00.000Z"),
        justAfterUtcMidnight,
        "America/New_York"
      )
    ).toBe(true);
    expect(
      isValidPtiShiftDate(
        new Date("2026-08-13T00:00:00.000Z"),
        justAfterUtcMidnight,
        "America/New_York"
      )
    ).toBe(false);
  });

  it("rejects an unknown IANA time zone", () => {
    expect(
      isValidPtiShiftDate(
        new Date("2026-08-06T00:00:00.000Z"),
        receivedAt,
        "Mars/Olympus_Mons"
      )
    ).toBe(false);
  });
});
