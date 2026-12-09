import { describe, it, expect } from "vitest";
import { classifyDaysLeft, bucketFor, deriveOverdueUpdate, deriveOverdueDemoteUpdate, OVERDUE_PROMOTE_FROM } from "./billing-cron";
import { startOfDayUTC } from "./date-utils";

/**
 * classifyDaysLeft/bucketFor are the load-bearing math behind the daily AR
 * digest's red/yellow/green bucketing. They need no DB, so unit-test them
 * directly at their boundaries — an off-by-one here would silently mis-bucket
 * every org's AR digest in production. See billing-cron.ts's file comment.
 */
describe("classifyDaysLeft / bucketFor", () => {
  it("daysLeft = -1 -> red (PAST DUE)", () => {
    expect(classifyDaysLeft(-1)).toBe("red");
    expect(bucketFor(9, 10)).toEqual({ daysLeft: -1, bucket: "red" });
  });

  it("daysLeft = 0 -> red (DUE TODAY)", () => {
    expect(classifyDaysLeft(0)).toBe("red");
    expect(bucketFor(10, 10)).toEqual({ daysLeft: 0, bucket: "red" });
  });

  it("daysLeft = 1 -> yellow", () => {
    expect(classifyDaysLeft(1)).toBe("yellow");
    expect(bucketFor(11, 10)).toEqual({ daysLeft: 1, bucket: "yellow" });
  });

  it("daysLeft = 3 -> yellow (the inclusive edge)", () => {
    expect(classifyDaysLeft(3)).toBe("yellow");
    expect(bucketFor(13, 10)).toEqual({ daysLeft: 3, bucket: "yellow" });
  });

  it("daysLeft = 4 -> green (just past the yellow window)", () => {
    expect(classifyDaysLeft(4)).toBe("green");
    expect(bucketFor(14, 10)).toEqual({ daysLeft: 4, bucket: "green" });
  });

  it("a large negative (-30) -> red", () => {
    expect(classifyDaysLeft(-30)).toBe("red");
    expect(bucketFor(-20, 10)).toEqual({ daysLeft: -30, bucket: "red" });
  });
});

/**
 * deriveOverdueUpdate builds the set-based updateMany that auto-derives
 * invoiceStatus="Overdue" (Phase C, C-2 server-truth fix). It's pure, so we (a)
 * assert the where/data SHAPE (promote-only set, positive/null-explicit predicates,
 * strict `lt` boundary — no `{not:}` C-1 footgun), and (b) SIMULATE the predicate
 * over a synthetic row matrix to prove the eligibility semantics behaviorally
 * (which statuses/dates promote vs. are left alone), since we can't run prod DB here.
 */
describe("deriveOverdueUpdate — where/data shape", () => {
  const start = startOfDayUTC(new Date("2026-07-08T14:30:00Z")); // 2026-07-08 00:00 UTC
  const u = deriveOverdueUpdate("orgX", start);

  it("promotes ONLY from Invoiced|Sent (never Overdue/Pending/Paid)", () => {
    expect(OVERDUE_PROMOTE_FROM).toEqual(["Invoiced", "Sent"]);
    expect(u.where.invoiceStatus).toEqual({ in: ["Invoiced", "Sent"] });
  });

  it("writes invoiceStatus=Overdue and scopes to the org", () => {
    expect(u.data).toEqual({ invoiceStatus: "Overdue" });
    expect(u.where.orgId).toBe("orgX");
  });

  it("gates on unpaid via null-equality (paidDate: null) — not a {not:} footgun", () => {
    expect(u.where.paidDate).toBe(null);
  });

  it("uses a STRICT lt on dueDate at start-of-today UTC (due-today is NOT overdue)", () => {
    expect(u.where.dueDate).toEqual({ lt: start });
    // Boundary reasoning: a row due exactly today (00:00 UTC) is NOT < start, so it
    // is excluded — 0 days past due. Due yesterday (< start) IS included.
    const dueYesterday = new Date("2026-07-07T00:00:00Z");
    const dueToday = start;
    const dueTomorrow = new Date("2026-07-09T00:00:00Z");
    expect(dueYesterday < (u.where.dueDate as { lt: Date }).lt).toBe(true);
    expect(dueToday < (u.where.dueDate as { lt: Date }).lt).toBe(false);
    expect(dueTomorrow < (u.where.dueDate as { lt: Date }).lt).toBe(false);
  });

  it("EXCLUDES COD via a POSITIVE load-relation predicate (owner rule, C-1: not {not:})", () => {
    // OWNER RULE (locked): a COD load must NEVER be promoted to Overdue. The filter
    // rides the required Financials→Load relation as a positive paymentMethod="BILL"
    // predicate (no {not:} footgun on the value).
    expect(u.where.load).toEqual({ paymentMethod: "BILL" });
  });
});

describe("deriveOverdueUpdate — eligibility matrix (simulated predicate)", () => {
  const start = startOfDayUTC(new Date("2026-07-08T00:00:00Z"));
  const u = deriveOverdueUpdate("orgX", start);
  const inSet = new Set((u.where.invoiceStatus as { in: string[] }).in);

  const methodFilter = (u.where.load as { paymentMethod: string }).paymentMethod;

  // Mirror the Prisma AND-of-predicates the DB would apply (NULL dueDate excluded
  // because `NULL < x` is never true, matching Prisma's `lt` semantics). Includes
  // the load-relation paymentMethod="BILL" predicate (owner rule: COD is excluded).
  // paymentMethod defaults to "BILL" here so pre-existing cases stay BILL-promoted.
  function wouldPromote(row: { invoiceStatus: string; paidDate: Date | null; dueDate: Date | null; paymentMethod?: string }): boolean {
    return (
      inSet.has(row.invoiceStatus) &&
      row.paidDate === null &&
      row.dueDate !== null &&
      row.dueDate < (u.where.dueDate as { lt: Date }).lt &&
      (row.paymentMethod ?? "BILL") === methodFilter
    );
  }

  const yesterday = new Date("2026-07-07T00:00:00Z");
  const today = start;
  const future = new Date("2026-08-01T00:00:00Z");

  it("Invoiced + past-due + unpaid -> promote", () => {
    expect(wouldPromote({ invoiceStatus: "Invoiced", paidDate: null, dueDate: yesterday })).toBe(true);
  });
  it("Sent + past-due + unpaid -> promote", () => {
    expect(wouldPromote({ invoiceStatus: "Sent", paidDate: null, dueDate: yesterday })).toBe(true);
  });
  it("Pending (unbilled) -> untouched even if past due", () => {
    expect(wouldPromote({ invoiceStatus: "Pending", paidDate: null, dueDate: yesterday })).toBe(false);
  });
  it("Paid -> untouched", () => {
    expect(wouldPromote({ invoiceStatus: "Paid", paidDate: null, dueDate: yesterday })).toBe(false);
  });
  it("already Overdue -> not re-matched (idempotent)", () => {
    expect(wouldPromote({ invoiceStatus: "Overdue", paidDate: null, dueDate: yesterday })).toBe(false);
  });
  it("future due date -> untouched", () => {
    expect(wouldPromote({ invoiceStatus: "Invoiced", paidDate: null, dueDate: future })).toBe(false);
  });
  it("due TODAY -> untouched (0 days past due, strict lt)", () => {
    expect(wouldPromote({ invoiceStatus: "Sent", paidDate: null, dueDate: today })).toBe(false);
  });
  it("null due date -> untouched", () => {
    expect(wouldPromote({ invoiceStatus: "Invoiced", paidDate: null, dueDate: null })).toBe(false);
  });
  it("paidDate set (already paid) -> untouched", () => {
    expect(wouldPromote({ invoiceStatus: "Sent", paidDate: new Date("2026-07-06T00:00:00Z"), dueDate: yesterday })).toBe(false);
  });
  it("COD + past-due + unpaid -> NOT promoted (owner rule)", () => {
    expect(wouldPromote({ invoiceStatus: "Invoiced", paidDate: null, dueDate: yesterday, paymentMethod: "COD" })).toBe(false);
  });
  it("BILL + past-due + unpaid -> promoted (COD exclusion doesn't over-reach)", () => {
    expect(wouldPromote({ invoiceStatus: "Invoiced", paidDate: null, dueDate: yesterday, paymentMethod: "BILL" })).toBe(true);
  });
});

/**
 * deriveOverdueDemoteUpdate — the DEMOTE half of the two-way date-sync (review
 * FIX D). Without it, a Telegram "Snooze 7d" (which writes dueDate+7 ONLY) or a
 * manual dueDate edit strands a cron-derived "Overdue" row forever: the promote
 * excludes "Overdue" from its source set, payment paths only write "Paid", and
 * the dropdown renders Overdue read-only. Same shape + simulated-matrix
 * discipline as the promote tests above.
 */
describe("deriveOverdueDemoteUpdate — where/data shape", () => {
  const start = startOfDayUTC(new Date("2026-07-08T14:30:00Z"));
  const u = deriveOverdueDemoteUpdate("orgX", start);

  it("demotes ONLY from 'Overdue' and writes 'Sent' (the migration's own demotion target)", () => {
    expect(u.where.invoiceStatus).toBe("Overdue");
    expect(u.data).toEqual({ invoiceStatus: "Sent" });
    expect(u.where.orgId).toBe("orgX");
  });

  it("gates on unpaid via null-equality (paidDate: null) — Paid rows never touched", () => {
    expect(u.where.paidDate).toBe(null);
  });

  it("no-longer-past-due = OR of null-equality and gte start-of-today (C-1 safe, no {not:})", () => {
    expect(u.where.OR).toEqual([{ dueDate: null }, { dueDate: { gte: start } }]);
  });
});

describe("deriveOverdueDemoteUpdate — eligibility matrix (simulated predicate)", () => {
  const start = startOfDayUTC(new Date("2026-07-08T00:00:00Z"));
  const u = deriveOverdueDemoteUpdate("orgX", start);

  // Mirror the Prisma AND(status, paidDate, OR(null | gte)) the DB would apply.
  function wouldDemote(row: { invoiceStatus: string; paidDate: Date | null; dueDate: Date | null }): boolean {
    const or = u.where.OR as Array<{ dueDate: null } | { dueDate: { gte: Date } }>;
    const dueMatches = or.some((branch) =>
      "gte" in (branch.dueDate ?? {})
        ? row.dueDate !== null && row.dueDate >= (branch.dueDate as { gte: Date }).gte
        : row.dueDate === null
    );
    return row.invoiceStatus === u.where.invoiceStatus && row.paidDate === null && dueMatches;
  }

  const yesterday = new Date("2026-07-07T00:00:00Z");
  const today = start;
  const snoozed = new Date("2026-07-15T23:59:59Z"); // Telegram Snooze 7d target

  it("SNOOZE SCENARIO: Overdue + dueDate moved 7d into the future -> demoted to Sent", () => {
    expect(wouldDemote({ invoiceStatus: "Overdue", paidDate: null, dueDate: snoozed })).toBe(true);
  });
  it("boundary: Overdue + dueDate = start of today -> demoted (due-today is NOT past due)", () => {
    expect(wouldDemote({ invoiceStatus: "Overdue", paidDate: null, dueDate: today })).toBe(true);
  });
  it("Overdue + null dueDate -> demoted (no due date = not past due; self-heal)", () => {
    expect(wouldDemote({ invoiceStatus: "Overdue", paidDate: null, dueDate: null })).toBe(true);
  });
  it("Overdue + STILL past due (due yesterday) -> NOT demoted", () => {
    expect(wouldDemote({ invoiceStatus: "Overdue", paidDate: null, dueDate: yesterday })).toBe(false);
  });
  it("Paid status -> never touched", () => {
    expect(wouldDemote({ invoiceStatus: "Paid", paidDate: null, dueDate: snoozed })).toBe(false);
  });
  it("paidDate set -> never touched (payment owns that transition)", () => {
    expect(wouldDemote({ invoiceStatus: "Overdue", paidDate: new Date("2026-07-06T00:00:00Z"), dueDate: snoozed })).toBe(false);
  });
  it("Sent/Invoiced/Pending -> not matched by the demote", () => {
    for (const s of ["Sent", "Invoiced", "Pending"]) {
      expect(wouldDemote({ invoiceStatus: s, paidDate: null, dueDate: snoozed })).toBe(false);
    }
  });
});

describe("promote/demote disjointness — the two writes can never fight in one run", () => {
  const start = startOfDayUTC(new Date("2026-07-08T00:00:00Z"));
  const promote = deriveOverdueUpdate("orgX", start);
  const demote = deriveOverdueDemoteUpdate("orgX", start);

  it("status sets are disjoint: promote sources exclude 'Overdue'; demote matches only 'Overdue'", () => {
    const promoteSet = (promote.where.invoiceStatus as { in: string[] }).in;
    expect(promoteSet).not.toContain("Overdue");
    expect(promoteSet).not.toContain(demote.where.invoiceStatus);
    expect(demote.where.invoiceStatus).toBe("Overdue");
  });

  it("NO row in the full status × dueDate × paidDate matrix matches both where-clauses", () => {
    const promoteSet = new Set((promote.where.invoiceStatus as { in: string[] }).in);
    const promoteLt = (promote.where.dueDate as { lt: Date }).lt;
    const demoteOr = demote.where.OR as Array<{ dueDate: null } | { dueDate: { gte: Date } }>;

    const matchesPromote = (r: { invoiceStatus: string; paidDate: Date | null; dueDate: Date | null }) =>
      promoteSet.has(r.invoiceStatus) && r.paidDate === null && r.dueDate !== null && r.dueDate < promoteLt;
    const matchesDemote = (r: { invoiceStatus: string; paidDate: Date | null; dueDate: Date | null }) =>
      r.invoiceStatus === demote.where.invoiceStatus &&
      r.paidDate === null &&
      demoteOr.some((b) =>
        "gte" in (b.dueDate ?? {})
          ? r.dueDate !== null && r.dueDate >= (b.dueDate as { gte: Date }).gte
          : r.dueDate === null
      );

    const statuses = ["Pending", "Invoiced", "Sent", "Overdue", "Paid"];
    const dueDates = [null, new Date("2026-07-07T00:00:00Z"), start, new Date("2026-08-01T00:00:00Z")];
    const paidDates = [null, new Date("2026-07-01T00:00:00Z")];
    for (const invoiceStatus of statuses) {
      for (const dueDate of dueDates) {
        for (const paidDate of paidDates) {
          const row = { invoiceStatus, paidDate, dueDate };
          expect(matchesPromote(row) && matchesDemote(row)).toBe(false);
        }
      }
    }
  });
});

// `groupBrokerReminders` and its four tests were deleted 2026-08-04 (§23 Decision 3,
// lever 2, signed "delete outright") together with their only caller — the billing
// cron's legacy per-broker "Past-due invoice reminder" send loop. There is no
// broker-facing email composed in this module any more; the AR agent's templates
// are the single source of dunning copy.
