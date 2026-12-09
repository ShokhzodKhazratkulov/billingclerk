/**
 * TMS revenue summary for true-net-P&L (P-C.2) — the revenue-side counterpart to
 * getExpenseSummary (src/lib/qbo/pnl-sync.ts). Sums earned money at its execution
 * grain: canonical compensation for direct Loads and one confirmed compensation
 * for each completed Trip. Active Trip child Loads are never counted separately.
 *
 * REVENUE DATE (the app-wide "money earned" anchor): deliveryDate, falling back
 * to createdAt only when deliveryDate is null — the SAME rule the dashboard
 * revenue chart and settlement windowing use, sourced from the ONE helper
 * (src/lib/revenue-date.ts) so the two can't drift. The [from, to] window is
 * inclusive on both ends (from at 00:00:00.000, to at 23:59:59.999 UTC — the
 * caller passes those exact boundaries, matching the qbo/expenses route).
 *
 * MONEY (C-5): every value is integer CENTS. A completed Trip without confirmed
 * pay contributes exact gross but null pay/contribution; summary totals contain
 * the known subset and contributionComplete=false so consumers must not present
 * that subset as an exact period net.
 *
 * RLS (C-1): Load + Financials are RLS-governed; the read runs INSIDE withOrg so
 * the app.current_org GUC is set (a bare query sees 0 rows). app-layer where
 * {orgId} stays as defense-in-depth on top of the GUC.
 */
import { withOrg } from "@/lib/with-org";
import { effectiveRevenueDate, isEarnedLoad } from "@/lib/revenue-date";
import { operationalMoney } from "@/lib/load-money";
import { contributionCents, MoneyError } from "@/lib/money";
import { tripGrossCents } from "@/lib/trips/economics";
import type { Prisma } from "@prisma/client";

export interface RevenueEvent {
  grain: "directLoad" | "trip";
  sourceId: string;
  earnedAt: Date;
  grossCents: number;
  driverPayCents: number | null;
  contributionCents: number | null;
  loadCount: number;
}

export interface RevenueEvents {
  events: RevenueEvent[];
  directLoadCount: number;
  tripCount: number;
  confirmedTripCount: number;
  incompleteTripCount: number;
}

export interface RevenueSummary {
  /** Exact gross earned by direct Loads plus completed Trips (cents). */
  grossCents: number;
  /** Known direct + confirmed Trip driver pay (cents). */
  driverPayCents: number;
  /** Known direct + confirmed Trip contribution (cents), before QBO expenses. */
  netCents: number;
  /** Count of underlying loads represented by the execution-grain events. */
  loadCount: number;
  directLoadCount: number;
  tripCount: number;
  confirmedTripCount: number;
  incompleteTripCount: number;
  contributionComplete: boolean;
}

function addCents(total: number, value: number, label: string): number {
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(value)) {
    throw new MoneyError(`${label} must use safe integer cents`);
  }
  const next = total + value;
  if (!Number.isSafeInteger(next)) throw new MoneyError(`${label} exceeds safe integer cents`);
  return next;
}

/**
 * Read the complete earned-money ledger without mixing execution grains.
 * Direct Loads contribute canonical LoadCompensation/Financials money. Active
 * Trip members are excluded from that pool and contribute exactly one Trip
 * event on office completion. A completed Trip without confirmed pay retains
 * gross but carries null pay/contribution so callers can refuse a fake net.
 */
type RevenueReadDb = Pick<Prisma.TransactionClient, "load" | "trip">;

/** Read an execution-grain revenue ledger inside an already-governed transaction. */
export async function readRevenueEvents(
  db: RevenueReadDb,
  orgId: string,
  from: Date,
  to: Date
): Promise<RevenueEvents> {
  const directLoads = await db.load.findMany({
    where: {
      orgId,
      status: "Delivered",
      tripLoads: { none: { removedAt: null } },
      OR: [
        { financials: { isNot: null } },
        { compensation: { is: { allocationStatus: "Confirmed" } } },
      ],
      AND: [{
        OR: [
          { deliveryDate: { gte: from, lte: to } },
          { deliveryDate: null, createdAt: { gte: from, lte: to } },
        ],
      }],
    },
    select: {
      id: true,
      status: true,
      deliveryDate: true,
      createdAt: true,
      financials: { select: { grossRate: true, driverPay: true, netProfit: true } },
      compensation: {
        select: {
          allocatedGrossCents: true,
          driverPayCents: true,
          netProfitCents: true,
          allocationStatus: true,
        },
      },
    },
  });
  const trips = await db.trip.findMany({
      where: { orgId, status: "Completed", completedAt: { gte: from, lte: to } },
      select: {
        id: true,
        completedAt: true,
        tripLoads: {
          where: { removedAt: null },
          select: {
            load: {
              select: {
                id: true,
                compensation: {
                  select: { allocatedGrossCents: true, allocationStatus: true },
                },
              },
            },
          },
        },
        compensations: {
          where: { status: "Confirmed" },
          orderBy: { confirmedAt: "desc" },
          take: 2,
          select: {
            grossBasisCents: true,
            driverPayCents: true,
            contributionCents: true,
          },
        },
      },
    });
  const events: RevenueEvent[] = [];
  for (const load of directLoads) {
    if (!isEarnedLoad(load)) continue;
    const earnedAt = effectiveRevenueDate(load.deliveryDate, load.createdAt);
    if (earnedAt < from || earnedAt > to) continue;
    const money = operationalMoney(load);
    if (!money) continue;
    if (contributionCents(money.gross, money.driverPay) !== money.net) {
      throw new MoneyError(`Direct Load ${load.id} money does not reconcile`);
    }
    events.push({
      grain: "directLoad",
      sourceId: load.id,
      earnedAt,
      grossCents: money.gross,
      driverPayCents: money.driverPay,
      contributionCents: money.net,
      loadCount: 1,
    });
  }

  let confirmedTripCount = 0;
  let incompleteTripCount = 0;
  for (const trip of trips) {
    if (!trip.completedAt) throw new MoneyError(`Completed Trip ${trip.id} has no completion time`);
    if (trip.compensations.length > 1) {
      throw new MoneyError(`Trip ${trip.id} has more than one Confirmed compensation`);
    }
    const loads = trip.tripLoads.map(({ load }) => load);
    const grossCents = tripGrossCents(loads);
    const compensation = trip.compensations[0] ?? null;
    if (!compensation) incompleteTripCount += 1;
    else {
      if (
        compensation.grossBasisCents !== grossCents ||
        contributionCents(compensation.grossBasisCents, compensation.driverPayCents) !==
          compensation.contributionCents
      ) {
        throw new MoneyError(`Trip ${trip.id} compensation does not reconcile`);
      }
      confirmedTripCount += 1;
    }
    events.push({
      grain: "trip",
      sourceId: trip.id,
      earnedAt: trip.completedAt,
      grossCents,
      driverPayCents: compensation?.driverPayCents ?? null,
      contributionCents: compensation?.contributionCents ?? null,
      loadCount: loads.length,
    });
  }

  return {
    events,
    directLoadCount: events.filter((event) => event.grain === "directLoad").length,
    tripCount: trips.length,
    confirmedTripCount,
    incompleteTripCount,
  };
}

export async function getRevenueEvents(
  orgId: string,
  from: Date,
  to: Date
): Promise<RevenueEvents> {
  return withOrg(orgId, (tx) => readRevenueEvents(tx, orgId, from, to));
}

/** Pure cross-foot used by the P&L route and non-HTTP report adapters. */
export function summarizeRevenueEvents(revenue: RevenueEvents): RevenueSummary {
  let grossCents = 0;
  let driverPayCents = 0;
  let netCents = 0;
  let loadCount = 0;

  for (const event of revenue.events) {
    grossCents = addCents(grossCents, event.grossCents, "Revenue gross");
    loadCount += event.loadCount;
    if (event.driverPayCents !== null && event.contributionCents !== null) {
      driverPayCents = addCents(driverPayCents, event.driverPayCents, "Revenue driver pay");
      netCents = addCents(netCents, event.contributionCents, "Revenue contribution");
    }
  }

  return {
    grossCents,
    driverPayCents,
    netCents,
    loadCount,
    directLoadCount: revenue.directLoadCount,
    tripCount: revenue.tripCount,
    confirmedTripCount: revenue.confirmedTripCount,
    incompleteTripCount: revenue.incompleteTripCount,
    contributionComplete: revenue.incompleteTripCount === 0,
  };
}

/**
 * Sum revenue/driver-pay/net for one org over [from, to] by revenue date.
 *
 * Direct Loads use deliveryDate with createdAt fallback. Completed Trips use
 * completedAt, which is the earned-money closeout boundary for Trip execution.
 */
export async function getRevenueSummary(
  orgId: string,
  from: Date,
  to: Date
): Promise<RevenueSummary> {
  const revenue = await getRevenueEvents(orgId, from, to);
  return summarizeRevenueEvents(revenue);
}
