import { describe, it, expect } from "vitest";
import {
  dayNumberUTC,
  daysUntilDue,
  calculateDueDate,
  formatDateUTC,
  addDaysUTC,
  addYearsUTC,
  mondayUTC,
  toDayStringUTC,
  parseDateDayStrict,
  isCodTerms,
  resolveDueDatePatch,
  monthSpanUTC,
  formatMonthRange,
  dayOfMonthUTC,
  startOfDayUTC,
} from "./date-utils";

const iso = (d: Date) => d.toISOString().slice(0, 10);

describe("dayNumberUTC / daysUntilDue", () => {
  it("compares calendar days, not instants", () => {
    // 23:59 and 00:01 UTC on the same day are the same day number
    expect(dayNumberUTC(new Date("2026-07-01T23:59:00Z"))).toBe(
      dayNumberUTC(new Date("2026-07-01T00:01:00Z"))
    );
  });
  it("signs days-until-due correctly", () => {
    const now = new Date("2026-07-01T18:00:00Z");
    expect(daysUntilDue("2026-07-03", now)).toBe(2);
    expect(daysUntilDue("2026-07-01", now)).toBe(0);
    expect(daysUntilDue("2026-06-28", now)).toBe(-3);
    expect(daysUntilDue(null, now)).toBeNull();
    expect(daysUntilDue("not a date", now)).toBeNull();
  });
});

describe("formatDateUTC", () => {
  it("shows the UTC calendar day a date-only string names, regardless of host TZ", () => {
    // "2026-07-01" parses as UTC midnight; local formatting would show
    // "6/30/2026" on any host west of UTC. UTC formatting never does.
    expect(formatDateUTC("2026-07-01")).toBe("7/1/2026");
    expect(formatDateUTC("2026-07-01", { month: "short", day: "numeric" })).toBe("Jul 1");
  });
  it("handles null/invalid with an em-dash", () => {
    expect(formatDateUTC(null)).toBe("—");
    expect(formatDateUTC("not a date")).toBe("—");
  });
});

describe("calculateDueDate", () => {
  it("Net 30 adds calendar days", () => {
    expect(iso(calculateDueDate("2026-01-01T00:00:00Z", "Net 30"))).toBe("2026-01-31");
  });
  it("business days skip weekends AND holidays (July 4th week 2026)", () => {
    // Thu Jul 2 → skips Fri Jul 3 (observed holiday), Sat, Sun → Mon 6, Tue 7
    expect(iso(calculateDueDate("2026-07-02T12:00:00Z", "2 Business Days"))).toBe("2026-07-07");
  });
  it("recognizes Christmas 2026 as a holiday regardless of host timezone", () => {
    // Wed Dec 23 → Thu 24 (1), skips Fri 25 (holiday) + weekend → Mon 28 (2).
    // Regression: a local getDay()/UTC toISOString() mix used to count Dec 25
    // as a business day on non-UTC hosts, landing the due date a day early.
    expect(iso(calculateDueDate("2026-12-23T12:00:00Z", "2 Business Days"))).toBe("2026-12-28");
  });
  it("holiday list covers 2027 (Thanksgiving)", () => {
    // Wed Nov 24 2027 → skips Thu 25 (Thanksgiving) → Fri 26
    expect(iso(calculateDueDate("2027-11-24T12:00:00Z", "1 Business Days"))).toBe("2027-11-26");
  });
});

describe("calculateDueDate — full payment-terms dialect (unified from invoice.ts termsDays)", () => {
  // These dialects previously lived in invoice.ts's termsDays with DIFFERENT
  // semantics (quick-pay as 2 CALENDAR days, no business-day walk). The
  // authority now owns them all; invoice.ts routes through here.
  it("the canonical Immediately option has a zero-day offset", () => {
    const d = calculateDueDate(new Date("2026-07-06T00:00:00Z"), "Immediately");
    expect(d.toISOString().slice(0, 10)).toBe("2026-07-06");
  });
  it("COD is due immediately", () => {
    const d = calculateDueDate(new Date("2026-07-06T00:00:00Z"), "COD");
    expect(d.toISOString().slice(0, 10)).toBe("2026-07-06");
  });
  it("Due on receipt is due immediately", () => {
    const d = calculateDueDate(new Date("2026-07-06T00:00:00Z"), "Due on receipt");
    expect(d.toISOString().slice(0, 10)).toBe("2026-07-06");
  });
  it("bare 'Quick Pay' means 2 BUSINESS days (skips the July-4 observed holiday + weekend)", () => {
    // Thu 2026-07-02 → Fri 7/3 is the observed holiday, Sat/Sun skipped →
    // Mon 7/6 (+1), Tue 7/7 (+2).
    const d = calculateDueDate(new Date("2026-07-02T00:00:00Z"), "Quick Pay");
    expect(d.toISOString().slice(0, 10)).toBe("2026-07-07");
  });
  it("a bare number ('45') is 45 calendar days (loadboard-import shape)", () => {
    const d = calculateDueDate(new Date("2026-01-01T00:00:00Z"), "45");
    expect(d.toISOString().slice(0, 10)).toBe("2026-02-15");
  });
});

describe("addDaysUTC", () => {
  it("adds days without mutating the input (calculateDueDate mutates; this must not)", () => {
    const start = new Date("2026-07-01T12:34:56Z");
    const later = addDaysUTC(start, 6);
    expect(iso(later)).toBe("2026-07-07");
    expect(iso(start)).toBe("2026-07-01"); // input untouched
  });
  it("rolls month/year boundaries and handles negative offsets", () => {
    expect(iso(addDaysUTC(new Date("2026-12-30T00:00:00Z"), 3))).toBe("2027-01-02");
    expect(iso(addDaysUTC(new Date("2026-03-01T00:00:00Z"), -1))).toBe("2026-02-28");
  });
});

describe("addYearsUTC", () => {
  it("shifts calendar years in UTC without mutating the input", () => {
    const start = new Date("2026-08-31T12:34:56Z");
    const earlier = addYearsUTC(start, -3);
    expect(earlier.toISOString()).toBe("2023-08-31T12:34:56.000Z");
    expect(start.toISOString()).toBe("2026-08-31T12:34:56.000Z");
  });

  it("uses explicit native UTC normalization for leap-day shifts", () => {
    expect(addYearsUTC(new Date("2024-02-29T00:00:00Z"), 1).toISOString()).toBe(
      "2025-03-01T00:00:00.000Z"
    );
  });
});

describe("mondayUTC", () => {
  it("a Sunday belongs to the PRECEDING Monday's week (getUTCDay Sunday=0 trap)", () => {
    // Sun 2026-07-05 → week of Mon 2026-06-29, not "next day" Mon 7/6
    expect(iso(mondayUTC(new Date("2026-07-05T18:00:00Z")))).toBe("2026-06-29");
  });
  it("crosses a year boundary", () => {
    // Thu 2026-01-01 → week of Mon 2025-12-29
    expect(iso(mondayUTC(new Date("2026-01-01T00:00:00Z")))).toBe("2025-12-29");
  });
  it("is idempotent and lands on Monday 00:00:00.000 UTC", () => {
    const once = mondayUTC(new Date("2026-07-03T23:59:59Z"));
    expect(iso(once)).toBe("2026-06-29");
    expect(once.toISOString()).toBe("2026-06-29T00:00:00.000Z");
    expect(mondayUTC(once).getTime()).toBe(once.getTime());
  });
});

describe("toDayStringUTC", () => {
  it("zero-pads month and day", () => {
    expect(toDayStringUTC(new Date(Date.UTC(2026, 2, 5)))).toBe("2026-03-05");
  });
  it("names the UTC calendar day, not the local one", () => {
    // 23:59 UTC is still Jul 1 in UTC even where local time has rolled over
    expect(toDayStringUTC(new Date("2026-07-01T23:59:00Z"))).toBe("2026-07-01");
  });
});

describe("parseDateDayStrict", () => {
  it("rejects impossible and malformed YYYY-MM-DD strings instead of normalizing", () => {
    expect(parseDateDayStrict("2026-02-30")).toBeNull();
    expect(parseDateDayStrict("2026-02-29")).toBeNull();
    expect(parseDateDayStrict("2026-13-01")).toBeNull();
    expect(parseDateDayStrict("2026-06-01T00:00:00Z")).toBeNull();
  });

  it("accepts real leap-day dates", () => {
    expect(parseDateDayStrict("2028-02-29")?.toISOString()).toBe("2028-02-29T00:00:00.000Z");
  });
});

describe("isCodTerms", () => {
  it("matches COD and Due on Receipt in any case", () => {
    expect(isCodTerms("COD")).toBe(true);
    expect(isCodTerms("cod check")).toBe(true);
    expect(isCodTerms("Due on Receipt")).toBe(true);
  });
  it("word boundary: 'c.o.d' and 'Code 30' are NOT COD", () => {
    expect(isCodTerms("c.o.d")).toBe(false);
    expect(isCodTerms("Code 30")).toBe(false);
  });
  it("plain net terms and empty inputs are not COD", () => {
    expect(isCodTerms("Net 30")).toBe(false);
    expect(isCodTerms(null)).toBe(false);
    expect(isCodTerms(undefined)).toBe(false);
  });
});

describe("resolveDueDatePatch (tri-state due-date wire semantics, audit #5)", () => {
  it("absent key -> undefined (Prisma leaves the stored value unchanged)", () => {
    expect(resolveDueDatePatch(undefined)).toBeUndefined();
  });
  it("null and '' -> null (EXPLICIT CLEAR — the DatePicker-deselect gesture)", () => {
    expect(resolveDueDatePatch(null)).toBeNull();
    expect(resolveDueDatePatch("")).toBeNull();
  });
  it("a date string -> Date (set)", () => {
    expect(iso(resolveDueDatePatch("2026-08-01")! as Date)).toBe("2026-08-01");
  });
  it("auto-calculated due date wins over set, clear, and absent", () => {
    const auto = new Date("2026-09-15T00:00:00Z");
    expect(resolveDueDatePatch("2026-08-01", auto)).toBe(auto);
    expect(resolveDueDatePatch(null, auto)).toBe(auto);
    expect(resolveDueDatePatch(undefined, auto)).toBe(auto);
  });
  it("unparseable string -> undefined (leave unchanged, never an Invalid Date write)", () => {
    expect(resolveDueDatePatch("not-a-date")).toBeUndefined();
  });
});

describe("monthSpanUTC (P-C.2 FIX A/B — coverage grading over a month-snapped window)", () => {
  it("same month → 1 regardless of day-of-month", () => {
    expect(monthSpanUTC(new Date("2026-01-01T00:00:00Z"), new Date("2026-01-31T23:59:59Z"))).toBe(1);
    expect(monthSpanUTC(new Date("2026-01-05T00:00:00Z"), new Date("2026-01-10T00:00:00Z"))).toBe(1);
  });
  it("Jan → Mar → 3 (inclusive both ends)", () => {
    expect(monthSpanUTC(new Date("2026-01-15T00:00:00Z"), new Date("2026-03-02T00:00:00Z"))).toBe(3);
  });
  it("crosses a year boundary: Dec 2025 → Feb 2026 → 3", () => {
    expect(monthSpanUTC(new Date("2025-12-01T00:00:00Z"), new Date("2026-02-28T00:00:00Z"))).toBe(3);
  });
});

describe("formatMonthRange (P-C.2 FIX A — the EFFECTIVE-window label)", () => {
  it("single month → 'Jan 2026'", () => {
    expect(formatMonthRange("2026-01-01", "2026-01-31")).toBe("Jan 2026");
  });
  it("multi-month same year → 'Jan–Mar 2026'", () => {
    expect(formatMonthRange("2026-01-01", "2026-03-31")).toBe("Jan–Mar 2026");
  });
  it("cross-year → 'Dec 2025 – Feb 2026'", () => {
    expect(formatMonthRange("2025-12-01", "2026-02-28")).toBe("Dec 2025 – Feb 2026");
  });
  it("malformed input falls back verbatim", () => {
    expect(formatMonthRange("garbage", "2026-01-31")).toBe("garbage – 2026-01-31");
  });
});

describe("dayOfMonthUTC (Phase C — ArSnapshot capture gate)", () => {
  it("returns the UTC day-of-month 1..31", () => {
    expect(dayOfMonthUTC(new Date("2026-07-01T00:00:00Z"))).toBe(1);
    expect(dayOfMonthUTC(new Date("2026-07-03T23:59:59Z"))).toBe(3);
    expect(dayOfMonthUTC(new Date("2026-07-31T12:00:00Z"))).toBe(31);
  });
  it("uses UTC components (a late-UTC instant that is next-day local still reads UTC)", () => {
    // 2026-07-31T23:30Z is Aug 1 in +05:00 local, but UTC day-of-month is 31.
    expect(dayOfMonthUTC(new Date("2026-07-31T23:30:00Z"))).toBe(31);
  });
});

describe("startOfDayUTC (Phase C — Overdue-derive boundary)", () => {
  it("floors to 00:00:00.000 UTC of the same calendar day", () => {
    expect(startOfDayUTC(new Date("2026-07-08T14:37:12.500Z")).toISOString()).toBe(
      "2026-07-08T00:00:00.000Z"
    );
  });
  it("agrees with dayNumberUTC: due < startOfDayUTC(now) iff due-day is strictly before today", () => {
    const now = new Date("2026-07-08T09:00:00Z");
    const start = startOfDayUTC(now);
    const yesterday = new Date("2026-07-07T23:00:00Z"); // any time yesterday
    const todayEarly = new Date("2026-07-08T00:00:00Z");
    expect(yesterday < start).toBe(true);
    expect(todayEarly < start).toBe(false); // due today is NOT past due
  });
  it("returns a NEW Date (input not mutated)", () => {
    const d = new Date("2026-07-08T14:00:00Z");
    const out = startOfDayUTC(d);
    expect(out).not.toBe(d);
    expect(d.toISOString()).toBe("2026-07-08T14:00:00.000Z");
  });
});
