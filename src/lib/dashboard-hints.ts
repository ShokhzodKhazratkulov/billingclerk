/**
 * Plain-English explanations for every dashboard card, surfaced via the ⓘ InfoHint
 * popover. Written for a car-haul company OWNER who may not read charts or know
 * finance jargon — every entry is { what, why } in one short sentence each:
 *   what — what this number/chart measures, in plain words.
 *   why  — why it matters to YOU / what to do about it.
 *
 * No numbers or data here — pure static copy, keyed by a stable id. Keep the voice
 * consistent: second person, concrete, no jargon ("money brokers owe you", not
 * "accounts receivable"). One source of truth so the copy stays coherent.
 */
export interface Hint {
  what: string;
  why: string;
}

export const DASHBOARD_HINTS = {
  // ── Zone 1 — exec KPI tiles ──
  outstandingAR: {
    what: "Money brokers owe you for loads you've delivered but haven't been paid for yet.",
    why: "This is cash you've already earned. The bigger it grows, the more is stuck out there — chase the oldest first.",
  },
  unbilled: {
    what: "Loads you've delivered but haven't invoiced yet — no bill has gone out.",
    why: "You can't get paid for a load you never billed. Anything here is money left on the table; invoice it.",
  },
  revenue: {
    what: "Total gross rate on loads delivered in the period you picked (Weekly / Monthly / Quarterly / Annual).",
    why: "Your top-line for the period. Compare it to the same period before (the ▲/▼ badge) to see if you're growing.",
  },
  marginPct: {
    what: "Your contribution after driver pay on directly dispatched Loads; Trip contribution is measured once per Trip on the Trips board.",
    why: "Keeping the two execution grains separate prevents one Trip payment from being repeated across its child Loads.",
  },
  dso: {
    what: "Average days from delivering a load to getting paid for it.",
    why: "How fast cash comes back. Lower is better — a rising number means brokers are paying you slower.",
  },
  bookedForward: {
    what: "Gross rate on loads you've booked that aren't delivered yet (pending or in transit).",
    why: "Revenue already lined up. A healthy number means your pipeline is full for the coming weeks.",
  },

  // ── Zone 2 — trend ──
  revenueTrend: {
    what: "Your gross revenue and profit margin, month by month, over the last year.",
    why: "The gap between the two lines is what you keep after driver pay. Watch the shape — is it climbing or sliding?",
  },

  // ── Needs-attention exception tiles ──
  overdueException: {
    what: "Invoices 31+ days past their due date and still unpaid — the same 31+ cutoff as the AR-aging bar's buckets (31-60, 61-90, 90+).",
    why: "The oldest, hardest-to-collect money. This counts 31+ only; the Past-due call list below counts anything 1+ day late, so its number will usually be higher.",
  },

  // ── Zone 3 — AR command center ──
  arAging: {
    what: "Your unpaid invoices sorted by how overdue they are — current, 31-60, 61-90, and 90+ days.",
    why: "The further right the money sits, the harder it is to collect. Anything 90+ days is at real risk — call now.",
  },
  billingPipeline: {
    what: "Unbilled is delivered base transport charges; Sent is the remaining invoice balance including accessorials. Paid is base transport charges on paid invoices, excluding accessorials, and does not measure cash received.",
    why: "Shows where cash is stuck. A big 'unbilled' slice is money you haven't even asked for yet.",
  },
  overdueCallList: {
    what: "The brokers who owe you money on ANY invoice 1+ day past due, biggest and oldest first, with their phone and email — broader than the Overdue (31+) card above, which only counts invoices 31+ days late.",
    why: "Your call list for today. Working the top of this list is the fastest way to turn past-due AR into cash.",
  },

  // ── Zone 4 — profit engine ──
  perCar: {
    what: "What direct Loads earn and keep per vehicle hauled; Trip economics live on the Trips board.",
    why: "This keeps a Trip's one driver payment from being misread as separate pay on every child Load.",
  },
  driverScorecard: {
    what: "Drivers ranked by contribution from directly dispatched Loads in the selected period.",
    why: "Shows who actually moves the money. Use it to reward your top earners and spot who's underperforming.",
  },
  topBrokers: {
    what: "Brokers ranked by direct-load revenue, with a red flag if one is more than 30% of that direct-load book.",
    why: "Too much from one broker is risky — if they leave or slow-pay, you're exposed. Spread the work.",
  },
  topLanes: {
    what: "Direct-load routes (origin → destination) ranked by contribution.",
    why: "Shows which lanes actually make you money, so you can chase more of the good ones and drop the losers.",
  },

  // ── Zone 5 — fleet & ops ──
  dispatchPulse: {
    what: "A quick count of your loads by status, plus anything unassigned or running past its date.",
    why: "The dispatcher's morning glance. Anything unassigned or past-date needs action today.",
  },
  fleetUtilization: {
    what: "How many loads each driver delivered this week — idle drivers show at the bottom.",
    why: "An idle truck is the most expensive thing you own. Idle drivers here are the ones to get moving.",
  },

  // ── Zone 6 — strategy & exceptions ──
  payVelocity: {
    what: "How quickly your invoices are getting paid lately.",
    why: "A leading sign of cash-flow health — if it's slowing, tighten up collections before it hurts.",
  },
  newVsRepeat: {
    what: "How much of this period's revenue came from brand-new brokers versus ones you've hauled for before.",
    why: "Repeat business is your base; new brokers are growth. You want a steady stream of both.",
  },
  loadCycleTime: {
    what: "How many days your loads take from pickup to delivery.",
    why: "Faster cycles mean more loads per truck. The 8+ day bucket is your chase-list of loads dragging on.",
  },
  driverPayPending: {
    what: "Driver pay on delivered direct Loads that has not been settled yet; Trip pay is tracked once per completed Trip.",
    why: "Reserve this plus the awaiting-settlement Trip pay shown on the Trips board before spending your AR.",
  },
} as const;

export type HintKey = keyof typeof DASHBOARD_HINTS;
