/**
 * AR-cron day-bucketing + per-broker reminder grouping — extracted from
 * src/app/api/cron/billing/route.ts (audit #9). This runs UNATTENDED every
 * day against real customer emails: an off-by-one in daysLeft = dueDay -
 * todayDay would silently mis-bucket every org's AR digest (spamming "PAST
 * DUE" on loads that aren't, or worse, silently STOPPING dunning on brokers
 * that actually owe money) with no test to catch it before prod. Pure
 * functions only — no Prisma, no I/O, no Date.now() inside — so the
 * boundaries (yesterday/today/the yellow-window edge) can be unit-tested
 * with plain day numbers. Mirrors the backoffMs() extraction in
 * process-jobs/backoff.test.ts: a pure fn pulled out of a cron route and
 * tested at its edges.
 */

export type ArBucket = "red" | "yellow" | "green";

/**
 * The billed-but-unpaid invoice statuses the daily cron PROMOTES to "Overdue"
 * once a row is 1+ calendar day past due. Deliberately Invoiced + Sent only —
 * NEVER "Pending" (unbilled: nothing to chase), NEVER "Paid" (settled), and
 * "Overdue" itself is excluded so already-converged rows don't re-match (the
 * set-based write is idempotent by construction).
 *
 * OWNERSHIP MODEL (Phase C, LOCKED): the cron is a TWO-WAY date-sync over its
 * owned value. It promotes (this set → Overdue, deriveOverdueUpdate) AND demotes
 * (Overdue → Sent when the row is no longer past due — deriveOverdueDemoteUpdate;
 * e.g. a Telegram "Snooze 7d" or a manual dueDate edit moved the due date into
 * the future). Without the demote branch a snoozed row would be stranded as
 * "Overdue" forever: nothing else writes it off that value except payment
 * (→ Paid) or a manual status edit. The cron still NEVER touches Pending or Paid
 * in either direction.
 */
export const OVERDUE_PROMOTE_FROM = ["Invoiced", "Sent"] as const;

/**
 * PROMOTE half of the two-way date-sync: the `updateMany({ where, data })` that
 * auto-derives invoiceStatus="Overdue" for one org, given the org id and the UTC
 * start-of-today Date. Pure (no I/O): the cron passes this straight to
 * `tx.financials.updateMany`, and it's unit-tested at its eligibility boundaries.
 *
 * Semantics (LOCKED, Phase C): "Overdue" = billed (Invoiced|Sent) AND unpaid
 * (paidDate IS NULL) AND 1+ FULL calendar day past dueDate. The date boundary
 * matches daysPastDue() (dayNumberUTC calendar-day diff ≥ 1): passing
 * `startOfTodayUTC` (00:00:00.000 UTC of today) with `dueDate: { lt }` selects
 * exactly the rows whose due day is STRICTLY BEFORE today — i.e. due yesterday or
 * earlier is Overdue, due today is NOT (0 days past due). Callers derive
 * startOfTodayUTC from the same frozen `now` used elsewhere in the iteration.
 *
 * C-1 safety: every predicate is POSITIVE or an explicit null-equality — an `in`
 * set, a `null` equality on paidDate, and a `lt` on dueDate. NO Prisma `{not:}`
 * on a nullable column (which would silently drop NULL rows). Rows with a NULL
 * dueDate are correctly EXCLUDED (a `lt` comparison against NULL is never true),
 * which is intended: no due date ⇒ not yet overdue.
 */
export function deriveOverdueUpdate(orgId: string, startOfTodayUTC: Date) {
  return {
    where: {
      orgId,
      // Spread to a MUTABLE string[] — Prisma's `in` filter rejects a readonly
      // tuple (which `OVERDUE_PROMOTE_FROM as const` would give).
      invoiceStatus: { in: [...OVERDUE_PROMOTE_FROM] as string[] },
      paidDate: null,
      dueDate: { lt: startOfTodayUTC },
      // OWNER RULE (locked): a COD load is collected as cash at delivery and never
      // enters the AR lifecycle — it must NEVER be promoted to "Overdue". Filter
      // through the required Financials→Load relation with a POSITIVE predicate
      // (paymentMethod = "BILL", C-1: never {not:} on the value). paymentMethod is
      // NOT NULL with a "BILL" default, so this drops no BILL rows. Direct nesting
      // (no `is` — that wrapper is for nullable to-one relations; Load is required
      // here, matching run.ts's `load: { customerId: … }` style).
      load: { paymentMethod: "BILL" },
    },
    data: { invoiceStatus: "Overdue" },
  };
}

/**
 * DEMOTE half of the two-way date-sync: the `updateMany({ where, data })` that
 * moves a cron-owned "Overdue" back to "Sent" when the row is NO LONGER past due
 * — its dueDate moved to today-or-future (Telegram "Snooze 7d" writes dueDate+7
 * only; a manual dueDate edit via PUT /api/loads does the same) or is NULL (no
 * due date ⇒ not past due; the OR-null branch self-heals any hypothetical
 * null-due Overdue row). Without this, such rows would be stranded: the promote
 * excludes "Overdue" from its source set, payment paths only ever write "Paid",
 * and the dropdown renders Overdue read-only.
 *
 * Demotion target "Sent" per the correction migration's own precedent (the
 * historical one-off scripts derived `due < today ? Overdue : Sent`); every
 * consumer lumps Invoiced/Sent together, so the distinction is cosmetic.
 *
 * DISJOINT from the promote by construction: the promote matches
 * invoiceStatus ∈ {Invoiced, Sent}, this matches exactly "Overdue" — no row can
 * satisfy both in one run (asserted by a unit test), so the two set-based writes
 * can never fight, in either execution order. Still NEVER touches Paid (status
 * not matched) or paid rows (paidDate: null) or Pending.
 *
 * C-1 safety: positive/null-explicit predicates only — a string equality, a null
 * equality on paidDate, and an OR of (null equality | gte) on dueDate. No
 * `{not:}` on a nullable column.
 */
export function deriveOverdueDemoteUpdate(orgId: string, startOfTodayUTC: Date) {
  return {
    where: {
      orgId,
      invoiceStatus: "Overdue",
      paidDate: null,
      OR: [{ dueDate: null }, { dueDate: { gte: startOfTodayUTC } }],
    },
    data: { invoiceStatus: "Sent" },
  };
}

/**
 * Classify a signed days-until-due value into the AR digest's traffic-light
 * bucket. daysLeft < 0 is overdue (red, "PAST DUE"); 0 is due today (also
 * red); 1..3 is the yellow warning window; anything beyond that is green.
 */
export function classifyDaysLeft(daysLeft: number): ArBucket {
  if (daysLeft < 0) return "red";
  if (daysLeft === 0) return "red";
  if (daysLeft <= 3) return "yellow";
  return "green";
}

/**
 * Given a load's due-day and today's day (both whole-day UTC indices from
 * dayNumberUTC), return the signed days-left and its bucket. Callers pass
 * day numbers rather than Dates so this stays pure and Date.now()-free.
 */
export function bucketFor(dueDay: number, todayDay: number): { bucket: ArBucket; daysLeft: number } {
  const daysLeft = dueDay - todayDay;
  return { daysLeft, bucket: classifyDaysLeft(daysLeft) };
}

// REMOVED 2026-08-04 (§23 Decision 3, lever 2 — signed "delete outright"):
// `OverdueLoadLike` + `groupBrokerReminders`, which existed solely to compose the
// billing cron's legacy per-broker "Past-due invoice reminder" email. Its only
// caller was that deleted send loop. Broker-facing dunning copy now lives in ONE
// place — src/lib/ar-agent/templates.ts, behind the agent's ladder/cap/cooldown
// and recipient-trust gates.
