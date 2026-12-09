import { describe, expect, it } from "vitest";
import { bucketIntakeRows } from "./evidence-intake-stats";

const WINDOW_START = new Date("2026-08-05T00:00:00.000Z");

describe("bucketIntakeRows", () => {
  it("emits exactly `days` entries, oldest first, even with zero input rows", () => {
    const days = bucketIntakeRows(WINDOW_START, 14, []);
    expect(days).toHaveLength(14);
    expect(days[0].day).toBe("2026-08-05");
    expect(days[13].day).toBe("2026-08-18");
    expect(days.every((d) => d.ingested === 0)).toBe(true);
  });

  it("never silently drops a day — the 2026-08-11 gap stays visible as a zero", () => {
    // The exact pattern measured live 2026-08-18: rows on 08-10 and 08-12, NONE on 08-11.
    const rows = [
      { createdAt: new Date("2026-08-10T12:00:00.000Z"), status: "Processed" },
      { createdAt: new Date("2026-08-12T09:00:00.000Z"), status: "Skipped" },
    ];
    const days = bucketIntakeRows(WINDOW_START, 14, rows);
    const gap = days.find((d) => d.day === "2026-08-11");
    expect(gap).toBeDefined();
    expect(gap?.ingested).toBe(0);
  });

  it("buckets each status into its own column, including a 'stuck' bucket for Processing (finding 9)", () => {
    const rows = [
      { createdAt: new Date("2026-08-06T01:00:00.000Z"), status: "Processed" },
      { createdAt: new Date("2026-08-06T02:00:00.000Z"), status: "Skipped" },
      { createdAt: new Date("2026-08-06T03:00:00.000Z"), status: "Review" },
      { createdAt: new Date("2026-08-06T04:00:00.000Z"), status: "Failed" },
      { createdAt: new Date("2026-08-06T05:00:00.000Z"), status: "Processing" },
    ];
    const days = bucketIntakeRows(WINDOW_START, 14, rows);
    const day = days.find((d) => d.day === "2026-08-06");
    expect(day).toEqual({
      day: "2026-08-06",
      ingested: 5,
      collected: 1,
      skipped: 1,
      needsReview: 1,
      failed: 1,
      stuck: 1,
    });
  });

  it("ingested always equals the sum of the five named buckets (completeness invariant)", () => {
    const rows = [
      { createdAt: new Date("2026-08-06T01:00:00.000Z"), status: "Processed" },
      { createdAt: new Date("2026-08-06T02:00:00.000Z"), status: "Processing" },
      { createdAt: new Date("2026-08-06T03:00:00.000Z"), status: "some-future-status" },
    ];
    const days = bucketIntakeRows(WINDOW_START, 14, rows);
    const day = days.find((d) => d.day === "2026-08-06")!;
    expect(day.ingested).toBe(3);
    expect(day.collected + day.skipped + day.needsReview + day.failed + day.stuck).toBe(day.ingested);
    // An unrecognized status is never silently dropped — it lands in `stuck` (fail-safe).
    expect(day.stuck).toBe(2);
  });

  it("drops a row that falls outside the requested window rather than mis-bucketing it", () => {
    const rows = [{ createdAt: new Date("2026-09-01T00:00:00.000Z"), status: "Processed" }];
    const days = bucketIntakeRows(WINDOW_START, 14, rows);
    expect(days.reduce((sum, d) => sum + d.ingested, 0)).toBe(0);
  });
});
