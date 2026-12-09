/**
 * Point-in-time AR aging snapshot writer (Phase C reporting-truth core).
 *
 * The dashboard's AR aging (ar-aging-bar.tsx) is recomputed live from TODAY'S date
 * every render — there is no history. This module captures ONE row per org per
 * closed month so "what did our AR look like at each month's close?" is answerable.
 *
 * Future captures share invoice-owning Financials, ledger reductions and
 * eligibility with the live AR views. Existing rows are never recalculated.
 *
 * dashboard-metrics.ts has no server imports, so
 * importing arAging into this server module is C-8-safe.
 */
import { invoiceOwnerRows, isOpenInvoiceAr } from "./invoice-ar";
import { arAging, type LoadLike } from "./dashboard-metrics";
import {
  dayOfMonthUTC,
  firstDayOfMonthUTC,
  previousMonthUTC,
} from "./date-utils";
import { withOrg } from "./with-org";

/**
 * The first few UTC days of a month during which the cron will capture the PRIOR
 * month's close. A window (not just day 1) so a missed 1st — a cron that didn't
 * fire, an org added mid-window — still self-heals without producing a
 * misleadingly-late "close" (a snapshot written on the 8th would read as if the
 * month closed a week late). The unique (orgId, monthKey) makes every day in
 * the window idempotent: the first successful day writes it, the rest no-op.
 */
export const AR_SNAPSHOT_CAPTURE_WINDOW_DAYS = 3;

/** True when `now` is inside the capture window (first N UTC days of a month). */
export function isArSnapshotCaptureDay(now: Date): boolean {
  return dayOfMonthUTC(now) <= AR_SNAPSHOT_CAPTURE_WINDOW_DAYS;
}

/**
 * The month a capture on `now` CLOSES: the first day (00:00:00.000 UTC) of the
 * month BEFORE the one `now` falls in. A capture in early July closes June (June 1
 * monthKey). This is the snapshot's stable identity and conflict key.
 */
export function closingMonthKey(now: Date): Date {
  return firstDayOfMonthUTC(previousMonthUTC(now));
}

/**
 * Capture + persist the AR aging snapshot for one org, gated to the capture
 * window. No-op (returns null) when today isn't a capture day OR a row already
 * exists for the closing month (the ≤3-day window self-heals a missed 1st without
 * double-writing). Otherwise computes the buckets via arAging() over the org's
 * loads (frozen at `now`) and inserts the row, returning the closing monthKey.
 *
 * `now` MUST be the caller's frozen per-org instant (the billing cron passes the
 * same `now` it uses for the overdue-derive and digest), stored as `asOf`.
 *
 * FIRST CAPTURE WINS: the existing-row gate above means a later window day (or a
 * re-fired cron) NEVER refreshes an already-captured month — the close is
 * deterministic, frozen at the first successful capture. Two concurrent fires
 * can both pass the existence check. The unique (orgId, monthKey) plus
 * INSERT ON CONFLICT DO
 * NOTHING makes the loser a no-op, preserving every value from the winner.
 */
export async function captureAndPersistArSnapshot(
  orgId: string,
  now: Date
): Promise<Date | null> {
  if (!isArSnapshotCaptureDay(now)) return null;
  const monthKey = closingMonthKey(now);

  return withOrg(orgId, async (tx) => {
    // Idempotency gate: skip if this closing month is already captured. The
    // conflict-safe insert below also preserves an existing row; this avoids the
    // arAging scan entirely on the 2nd/3rd window day.
    const existing = await tx.arSnapshot.findUnique({
      where: { orgId_monthKey: { orgId, monthKey } },
      select: { id: true },
    });
    if (existing) return null;

    // Read all loads and their invoice Financials (arAging's
    // isOpenInvoice filters to open ones), minimal select of exactly the fields
    // arAging reads. status is selected because LoadLike carries it (arAging's
    // sibling functions read it; harmless here and keeps the shape honest).
    const loads = await tx.load.findMany({
      where: { orgId },
      select: {
        id: true,
        status: true,
        // OWNER RULE (locked): select paymentMethod so arAging()/isOpenInvoice can
        // EXCLUDE COD loads from the snapshot (both the bucket cents via
        // dashboard-metrics.ts countsForMoney and the openInvoiceCount above). If
        // this weren't selected, every load would read paymentMethod=undefined →
        // treated as BILL → COD silently counted into the historical AR aging.
        paymentMethod: true,
        financials: {
          select: { id: true, invoiceNumber: true, invoiceVoidedAt: true, invoicedAt: true, grossRate: true, invoiceAccessorialCents: true, paidAmountCents: true, writeOffCents: true, invoiceStatus: true, dueDate: true },
        },
      },
    });

    const buckets = arAging(loads as LoadLike[], now.getTime());
    const openInvoiceCount = invoiceOwnerRows(loads).filter(isOpenInvoiceAr).length;

    const inserted = await tx.arSnapshot.createMany({
      skipDuplicates: true,
      data: {
        orgId,
        monthKey,
        asOf: now,
        currentCents: buckets.current,
        d31_60Cents: buckets.d31_60,
        d61_90Cents: buckets.d61_90,
        d90plusCents: buckets.d90plus,
        overdueCents: buckets.overdue,
        totalCents: buckets.total,
        openInvoiceCount,
      },
    });

    return inserted.count === 1 ? monthKey : null;
  });
}
