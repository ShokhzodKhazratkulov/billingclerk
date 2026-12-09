import { describe, it, expect } from "vitest";
import { proposeForInvoice, isChaseable, type OpenInvoice, type PriorSend } from "./propose";
import type { BrokerRisk } from "./risk";

/**
 * propose.ts — escalation-ladder transitions. Pins: no-action-within-norm, the
 * norm+7/+14/+21 tiers, cooldown, never-downgrade, level-4 repeat-offender, the
 * lowConfidence level-2 cap, and Paid/Pending/no-due hard skips.
 *
 * Dates are UTC day-strings; `now` is a fixed instant. "past norm by N days" =
 * dueDate + medianDaysLate + N. A confident broker with median 0 escalates on raw
 * days-past-due; a chronic-late broker (median 30) escalates 30 days later.
 */

const NOW = new Date("2026-07-01T12:00:00Z");

/** A confident broker (enough history) with the given median days-late. */
function confidentBroker(medianDaysLate: number): BrokerRisk {
  return {
    customerId: "b",
    paidCount: 10,
    medianDaysLate,
    p90DaysLate: medianDaysLate + 10,
    shortPayRate: 0,
    knownAmountCount: 10,
    openExposureCents: 0,
    lowConfidence: false,
  };
}

function lowConfBroker(): BrokerRisk {
  return {
    customerId: "b",
    paidCount: 1,
    medianDaysLate: null,
    p90DaysLate: null,
    shortPayRate: null,
    knownAmountCount: 0,
    openExposureCents: 0,
    lowConfidence: true,
  };
}

/** Build an open invoice due N days before NOW (positive N = N days past due). */
function openInvoiceDueDaysAgo(daysAgo: number, over: Partial<OpenInvoice> = {}): OpenInvoice {
  const due = new Date(NOW);
  due.setUTCDate(due.getUTCDate() - daysAgo);
  return {
    financialsId: "fin1",
    customerId: "b",
    invoiceStatus: "Sent",
    paidDate: null,
    dueDate: due.toISOString(),
    grossRateCents: 100000,
    priorSends: [],
    priorLevel3Cycles: 0,
    ...over,
  };
}

/**
 * A prior touch that DEMONSTRABLY REACHED the broker (an `accepted` email, or a
 * `recorded` call-note) N days before NOW — both set memberships true.
 */
function sentDaysAgo(level: number, daysAgo: number): PriorSend {
  const d = new Date(NOW);
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return { level, sentAt: d.toISOString(), cools: true, reached: true };
}

/**
 * A prior touch we CANNOT prove landed — an `unknown`. It holds the 4-day
 * cooldown (something may have reached the broker) but it must never ratchet the
 * ladder, because the escalation copy asserts a prior touch as a fact.
 */
function unknownDaysAgo(level: number, daysAgo: number): PriorSend {
  const d = new Date(NOW);
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return { level, sentAt: d.toISOString(), cools: true, reached: false };
}

/**
 * A level-4 internal call-note N days ago: `recorded` is in the LADDER set but
 * NOT the cooldown set — a flag raised for a human puts nothing in front of the
 * broker, so it must not block a genuine email that comes due tomorrow.
 */
function callNoteDaysAgo(level: number, daysAgo: number): PriorSend {
  const d = new Date(NOW);
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return { level, sentAt: d.toISOString(), cools: false, reached: true };
}

describe("isChaseable", () => {
  it("accepts Invoiced/Sent/Overdue, rejects Pending/Paid", () => {
    expect(isChaseable("Invoiced")).toBe(true);
    expect(isChaseable("Sent")).toBe(true);
    expect(isChaseable("Overdue")).toBe(true);
    expect(isChaseable("Pending")).toBe(false);
    expect(isChaseable("Paid")).toBe(false);
  });
});

describe("hard skips", () => {
  it("Paid row → no action (paidDate present)", () => {
    const inv = openInvoiceDueDaysAgo(30, { invoiceStatus: "Paid", paidDate: new Date().toISOString() });
    expect(proposeForInvoice(inv, confidentBroker(0), NOW)).toBeNull();
  });
  it("Pending (unbilled) row → no action", () => {
    const inv = openInvoiceDueDaysAgo(30, { invoiceStatus: "Pending" });
    expect(proposeForInvoice(inv, confidentBroker(0), NOW)).toBeNull();
  });
  it("a row with a non-null paidDate but Sent status → no action (C-1/C-7 defensive)", () => {
    const inv = openInvoiceDueDaysAgo(30, { paidDate: new Date().toISOString() });
    expect(proposeForInvoice(inv, confidentBroker(0), NOW)).toBeNull();
  });
  it("no due date → no action", () => {
    const inv = openInvoiceDueDaysAgo(30, { dueDate: null });
    expect(proposeForInvoice(inv, confidentBroker(0), NOW)).toBeNull();
  });
});

describe("no action within the broker's own norm", () => {
  it("a chronic-late broker (median 30) at day 15 is NOT yet actionable", () => {
    const inv = openInvoiceDueDaysAgo(15);
    expect(proposeForInvoice(inv, confidentBroker(30), NOW)).toBeNull();
  });
  it("an on-time broker (median 0) at day 2 (within grace) is NOT actionable", () => {
    const inv = openInvoiceDueDaysAgo(2);
    expect(proposeForInvoice(inv, confidentBroker(0), NOW)).toBeNull();
  });
});

describe("ladder tiers (confident broker, median 0)", () => {
  it("norm + grace → level 1 gentle", () => {
    const p = proposeForInvoice(openInvoiceDueDaysAgo(4), confidentBroker(0), NOW);
    expect(p?.level).toBe(1);
    expect(p?.reasoning).toContain("level 1");
  });
  it("norm + 7 → level 2 firm", () => {
    expect(proposeForInvoice(openInvoiceDueDaysAgo(7), confidentBroker(0), NOW)?.level).toBe(2);
  });
  it("norm + 14 → level 3 final notice", () => {
    expect(proposeForInvoice(openInvoiceDueDaysAgo(14), confidentBroker(0), NOW)?.level).toBe(3);
  });
  it("norm + 21 → level 4 flag for call", () => {
    expect(proposeForInvoice(openInvoiceDueDaysAgo(21), confidentBroker(0), NOW)?.level).toBe(4);
  });
  it("the norm SHIFTS the tiers: a median-30 broker hits level 1 only at day ~34", () => {
    expect(proposeForInvoice(openInvoiceDueDaysAgo(33), confidentBroker(30), NOW)?.level).toBe(1);
    expect(proposeForInvoice(openInvoiceDueDaysAgo(28), confidentBroker(30), NOW)).toBeNull();
  });
});

describe("early payers are never punished (norm floored at 0 — adversarial fix 1)", () => {
  // An unfloored negative median would ADD |median| to daysPastNorm: a median −10
  // broker at 1d past due read as "11d past norm" → an immediate level-2 firm
  // email to our BEST payer as first-ever contact. The floor makes early/on-time
  // brokers escalate on raw calendar days-past-due, identical to a median-0 broker.
  it("median −10 broker at 1d past due → NO action (within grace, never level 2)", () => {
    expect(proposeForInvoice(openInvoiceDueDaysAgo(1), confidentBroker(-10), NOW)).toBeNull();
  });
  it("median −10 broker at 4d past due → level 1 gentle (never 2/3)", () => {
    const p = proposeForInvoice(openInvoiceDueDaysAgo(4), confidentBroker(-10), NOW);
    expect(p?.level).toBe(1);
  });
  it("median −10 broker escalates on the SAME schedule as a median-0 broker", () => {
    for (const daysAgo of [1, 4, 7, 14, 21]) {
      const early = proposeForInvoice(openInvoiceDueDaysAgo(daysAgo), confidentBroker(-10), NOW);
      const onTime = proposeForInvoice(openInvoiceDueDaysAgo(daysAgo), confidentBroker(0), NOW);
      expect(early?.level ?? null).toBe(onTime?.level ?? null);
    }
  });
  it("reasoning never renders a negative norm", () => {
    const p = proposeForInvoice(openInvoiceDueDaysAgo(5), confidentBroker(-10), NOW);
    expect(p?.reasoning).not.toMatch(/-\d+d norm/);
    expect(p?.reasoning).toContain("0d norm");
  });
});

describe("cooldown — no two sends within SEND_COOLDOWN_DAYS", () => {
  it("a level-1 sent 2 days ago blocks any new proposal today (cooldown)", () => {
    const inv = openInvoiceDueDaysAgo(21, { priorSends: [sentDaysAgo(1, 2)] });
    expect(proposeForInvoice(inv, confidentBroker(0), NOW)).toBeNull();
  });
  it("past cooldown, a stale level-1 (5d old) bumps to level 2", () => {
    const inv = openInvoiceDueDaysAgo(8, { priorSends: [sentDaysAgo(1, 5)] });
    expect(proposeForInvoice(inv, confidentBroker(0), NOW)?.level).toBe(2);
  });
});

describe("never downgrade", () => {
  it("never proposes a level <= the last SENT level for this invoice", () => {
    // Day 7 would be level 2, but a level-2 was already sent (6d ago, past cooldown)
    // → nothing new to say at level 2 → no action.
    const inv = openInvoiceDueDaysAgo(7, { priorSends: [sentDaysAgo(2, 6)] });
    expect(proposeForInvoice(inv, confidentBroker(0), NOW)).toBeNull();
  });
  it("a prior level-3 send blocks a level-2 re-proposal even when time says level 2", () => {
    const inv = openInvoiceDueDaysAgo(7, { priorSends: [sentDaysAgo(3, 6)] });
    const p = proposeForInvoice(inv, confidentBroker(0), NOW);
    // Either no action or a strictly-higher level — never level ≤ 3.
    expect(p === null || p.level > 3).toBe(true);
  });
});

describe("level-4 repeat offender", () => {
  it(">=2 prior level-3 cycles → jump straight to level 4 regardless of day tier", () => {
    const inv = openInvoiceDueDaysAgo(8, { priorLevel3Cycles: 2, priorSends: [sentDaysAgo(2, 10)] });
    const p = proposeForInvoice(inv, confidentBroker(0), NOW);
    expect(p?.level).toBe(4);
    expect(p?.reasoning).toMatch(/repeat offender/i);
  });
});

describe("lowConfidence cap at level 2", () => {
  it("a thin-history broker deep past due is CAPPED at level 2 (never 3/4)", () => {
    const inv = openInvoiceDueDaysAgo(30); // would be level 4 for a confident broker
    const p = proposeForInvoice(inv, lowConfBroker(), NOW);
    expect(p?.level).toBe(2);
    expect(p?.reasoning).toMatch(/thin payment history|terms-based/i);
  });
  it("a thin-history broker who already got level 2 → no further action (cap reached)", () => {
    const inv = openInvoiceDueDaysAgo(30, { priorSends: [sentDaysAgo(2, 10)] });
    expect(proposeForInvoice(inv, lowConfBroker(), NOW)).toBeNull();
  });
  it("undefined risk (broker never scored) is treated as lowConfidence", () => {
    const inv = openInvoiceDueDaysAgo(30);
    expect(proposeForInvoice(inv, undefined, NOW)?.level).toBe(2);
  });
});

describe("reasoning carries real numbers", () => {
  it("includes days-past-due and the norm for a confident broker", () => {
    const p = proposeForInvoice(openInvoiceDueDaysAgo(21), confidentBroker(7), NOW);
    expect(p?.reasoning).toMatch(/past due/);
    expect(p?.reasoning).toMatch(/norm/);
  });
});

describe("R3 pause gate (C-2 — enforced here, not just displayed)", () => {
  /** A pause whose window ends `days` from NOW (negative = already lapsed). */
  function pauseInDays(days: number): { pausedUntil: string } {
    const d = new Date(NOW);
    d.setUTCDate(d.getUTCDate() + days);
    return { pausedUntil: d.toISOString() };
  }

  it("an ACTIVE pause (pausedUntil in the future) → no proposal even for a deeply-overdue invoice", () => {
    const inv = openInvoiceDueDaysAgo(40); // would normally propose a firm/final notice
    expect(proposeForInvoice(inv, confidentBroker(0), NOW)).not.toBeNull(); // sanity: would fire without a pause
    expect(proposeForInvoice(inv, confidentBroker(0), NOW, pauseInDays(5))).toBeNull();
  });

  it("a pause ending TODAY still suppresses (day-granularity, inclusive of today)", () => {
    const inv = openInvoiceDueDaysAgo(40);
    expect(proposeForInvoice(inv, confidentBroker(0), NOW, pauseInDays(0))).toBeNull();
  });

  it("a pause whose window already PASSED does NOT suppress — the invoice proposes again", () => {
    const inv = openInvoiceDueDaysAgo(40);
    expect(proposeForInvoice(inv, confidentBroker(0), NOW, pauseInDays(-1))).not.toBeNull();
  });

  it("undefined pause is the normal (unpaused) path", () => {
    const inv = openInvoiceDueDaysAgo(40);
    expect(proposeForInvoice(inv, confidentBroker(0), NOW, undefined)).not.toBeNull();
  });
});

describe("THE TWO SETS — cooldown vs ladder (R2 fix, G-Δ1)", () => {
  /**
   * T29 — THE REGRESSION LOCK for the measured feasibility BLOCKER.
   *
   * Before the fix, ONE `recent` fed both the cooldown gate and chooseLevel's
   * staleness bump. An `unknown` level-2 touch at day 0 therefore drove
   * chooseLevel to return 3 at day 7 — and because `alreadySent` was 0 (nothing
   * had been PROVEN to reach the broker), `level <= alreadySent` passed and the
   * broker received a FINAL NOTICE built on a message nobody could show had ever
   * arrived. That is §5.1's fabricated ladder, rebuilt in a new costume.
   *
   * NEGATIVE CONTROL: pass the unfiltered `recentAny` into chooseLevel (i.e.
   * revert `recentReached` to `mostRecentSend(inv.priorSends)`) — this returns 3.
   */
  it("T29 — an UNKNOWN level-2 touch 7 days ago proposes level 2 AGAIN, never level 3", () => {
    const inv = openInvoiceDueDaysAgo(9, { priorSends: [unknownDaysAgo(2, 7)] });
    const p = proposeForInvoice(inv, confidentBroker(0), NOW);
    expect(p).not.toBeNull();
    // A SECOND attempt at the SAME firmness — exactly what the two-set split is
    // for. Not an escalation built on an unproven premise.
    expect(p!.level).toBe(2);
    // And the reasoning must not claim a prior touch it cannot vouch for.
    expect(p!.reasoning).not.toContain("prior touch unanswered");
  });

  it("the same touch as ACCEPTED does escalate to 3 — proving the test discriminates", () => {
    const inv = openInvoiceDueDaysAgo(9, { priorSends: [sentDaysAgo(2, 7)] });
    const p = proposeForInvoice(inv, confidentBroker(0), NOW);
    expect(p!.level).toBe(3);
    expect(p!.reasoning).toContain("prior touch unanswered");
  });

  it("an UNKNOWN touch 1 day ago still BLOCKS the proposal (it holds the cooldown)", () => {
    const inv = openInvoiceDueDaysAgo(30, { priorSends: [unknownDaysAgo(2, 1)] });
    expect(proposeForInvoice(inv, confidentBroker(0), NOW)).toBeNull();
  });

  it("an unknown level-3 touch does NOT count toward the repeat-offender jump", () => {
    // priorLevel3Cycles is counted by the CALLER with countsTowardEscalationLevel,
    // so an ambiguous final notice never contributes. Here the invoice carries an
    // unknown L3 touch and zero counted cycles: the ladder must not jump to 4.
    const inv = openInvoiceDueDaysAgo(12, { priorSends: [unknownDaysAgo(3, 8)], priorLevel3Cycles: 0 });
    const p = proposeForInvoice(inv, confidentBroker(0), NOW);
    expect(p!.level).toBeLessThan(4);
  });

  it("a level-4 CALL-NOTE ratchets the ladder (terminal) but leaves NO cooldown", () => {
    // reached=true → alreadySent becomes 4 → nothing further is ever proposed for
    // this invoice. Without `recorded` in the ladder set the proposer would
    // re-propose "flag for a human call" on every pass forever.
    const terminal = openInvoiceDueDaysAgo(40, { priorSends: [callNoteDaysAgo(4, 1)] });
    expect(proposeForInvoice(terminal, confidentBroker(0), NOW)).toBeNull();

    // cools=false → a call-note at a LOWER per-invoice level (which is what a
    // level-4 BROKER statement fans out onto its level-1..3 invoices) must not
    // suppress a real email one day later.
    const stillChaseable = openInvoiceDueDaysAgo(40, { priorSends: [callNoteDaysAgo(1, 1)] });
    const p = proposeForInvoice(stillChaseable, confidentBroker(0), NOW);
    expect(p).not.toBeNull();
    expect(p!.level).toBeGreaterThan(1);
  });
});
