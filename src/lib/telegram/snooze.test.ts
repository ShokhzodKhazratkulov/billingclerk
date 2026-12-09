import { describe, it, expect } from "vitest";
import { snoozedDueDate } from "./snooze";

describe("snoozedDueDate", () => {
  it("is idempotent: the same instant called twice produces identical timestamps", () => {
    const now = new Date("2026-07-05T14:32:00Z");
    expect(snoozedDueDate(now).getTime()).toBe(snoozedDueDate(now).getTime());
  });

  it("is idempotent across re-delivery/double-tap: two different times on the SAME UTC day produce identical timestamps", () => {
    const morning = new Date("2026-07-05T00:00:01Z");
    const night = new Date("2026-07-05T23:59:00Z");
    expect(snoozedDueDate(morning).getTime()).toBe(snoozedDueDate(night).getTime());
  });

  it("returns exactly UTC 23:59:59.999 seven days after the input's UTC day", () => {
    const now = new Date("2026-07-05T09:15:00Z");
    const result = snoozedDueDate(now);
    expect(result.toISOString()).toBe("2026-07-12T23:59:59.999Z");
  });

  it("crosses a month boundary correctly (Jul 28 -> Aug 4)", () => {
    const now = new Date("2026-07-28T10:00:00Z");
    const result = snoozedDueDate(now);
    expect(result.toISOString()).toBe("2026-08-04T23:59:59.999Z");
  });
});
