/**
 * Server-side office finance reads for the native client.
 *
 * SERVER-ONLY: pulls in db/with-org (RLS). A client bundle must never import
 * it (C-8) — `finance-contract.ts` is the client-safe projection module.
 *
 * This file assembles NO money. Direct-load gross/pay/contribution come from
 * `operationalMoney` (the canonical grain that survives split Orders). A Trip
 * child keeps its commercial gross but returns null pay/contribution because
 * those are confirmed once at Trip grain. Receivable amounts are copied
 * straight off `Financials`. Overdue is measured with `daysUntilDue` against
 * the SERVER clock so mobile can never disagree with the books because a device
 * clock is wrong.
 */
import { isDriverCollectionMethod } from "@/lib/collection-method";
import "server-only";
import { collectionDueCents } from "@/lib/collection-amount";
import { collectionStageForMethod } from "@/lib/collection-method";
import { withOrg } from "@/lib/with-org";
import { daysUntilDue, toDayStringUTC } from "@/lib/date-utils";
import { operationalMoney } from "@/lib/load-money";
import { isBilled } from "@/lib/invoice-status";
import { markPaidIneligibleReason } from "@/lib/mark-paid-eligibility";
import type {
  MobileFinanceSummary,
  MobileInvoiceState,
  MobileLoadFinance,
  MobileReceivable,
} from "@/lib/mobile/finance-contract";

/** Row ceiling for the receivables window. Mirrors the mobile loads route so
 *  the two surfaces truncate the same way — and unlike that route, the
 *  truncation is REPORTED to the client rather than silently presented as a
 *  complete book. */
export const MOBILE_RECEIVABLE_LIMIT = 200;

const MONEY_SELECT = {
  id: true,
  loadNumber: true,
  paymentMethod: true,
  collectionAmountCents: true,
  customer: { select: { name: true } },
  financials: {
    select: {
      grossRate: true,
      driverPay: true,
      netProfit: true,
      paidAmountCents: true,
      invoiceStatus: true,
      invoiceNumber: true,
      dueDate: true,
      paidDate: true,
      paymentReference: true,
    },
  },
  compensation: {
    select: {
      allocatedGrossCents: true,
      driverPayCents: true,
      netProfitCents: true,
      allocationStatus: true,
    },
  },
  tripLoads: {
    where: { removedAt: null },
    take: 1,
    select: {
      trip: { select: { id: true, tripNumber: true } },
    },
  },
} as const;

type MoneyRow = {
  id: string;
  loadNumber: string | null;
  paymentMethod: string | null;
  collectionAmountCents?: number | null;
  customer: { name: string | null } | null;
  financials: {
    grossRate: number;
    driverPay: number;
    netProfit: number;
    paidAmountCents: number | null;
    invoiceStatus: string;
    invoiceNumber: string | null;
    dueDate: Date | null;
    paidDate: Date | null;
    paymentReference: string | null;
  } | null;
  compensation: {
    allocatedGrossCents: number | null;
    driverPayCents: number | null;
    netProfitCents: number | null;
    allocationStatus: string | null;
  } | null;
  tripLoads: readonly {
    trip: { id: string; tripNumber: string };
  }[];
};

function invoiceState(row: MoneyRow): MobileInvoiceState {
  const status = row.financials?.invoiceStatus;
  if (status === "Paid") return "Paid";
  if (status === "Overdue") return "Overdue";
  if (status === "Sent") return "Sent";
  if (status === "Invoiced") return "Invoiced";
  return "Unbilled";
}

function isCodLoad(row: MoneyRow): boolean {
  return isDriverCollectionMethod(row.paymentMethod);
}

/** Days past due, or null when there is no due date. Positive means overdue;
 *  due today is 0 days past due and therefore NOT overdue, matching the locked
 *  billing-cron semantics. */
function daysOverdue(due: Date | null, now: Date): number | null {
  if (!due) return null;
  const until = daysUntilDue(due, now);
  if (until === null) return null;
  return until < 0 ? -until : 0;
}

/**
 * The receivables window for one org: billed-and-unpaid loads, soonest due
 * first. Returns the rows plus whether the ceiling was hit, so the caller can
 * tell the user the totals describe a window (C-2: never present a truncated
 * set as complete).
 *
 * COD loads are EXCLUDED. That is the standing owner rule, enforced identically
 * by `ar-collected.ts`, `ar-snapshot.ts`, `billing-sections.ts`, and
 * `billing-cron` (which will not promote a COD row to Overdue). Cash collected
 * at delivery is not a receivable, and showing it as one on mobile would make
 * the phone disagree with every other surface.
 */
export async function readMobileReceivables(
  orgId: string,
  now: Date = new Date()
): Promise<{ receivables: MobileReceivable[]; truncated: boolean }> {
  const rows = (await withOrg(orgId, (tx) =>
    tx.load.findMany({
      where: {
        orgId,
        // prisma-not-ok: Load.status is `String @default("Pending")`, NON-nullable.
        status: { not: "Cancelled" },
        // prisma-not-ok: Load.paymentMethod is `String @default("BILL")`, NON-nullable.
        paymentMethod: { notIn: ["COP", "COD"] },
        // prisma-not-ok: Financials.invoiceStatus is `String @default("Pending")`, NON-nullable.
        financials: { is: { invoiceStatus: { not: "Paid" } } },
      },
      select: MONEY_SELECT,
      orderBy: [{ financials: { dueDate: "asc" } }, { id: "asc" }],
      take: MOBILE_RECEIVABLE_LIMIT + 1,
    })
  )) as MoneyRow[];

  const truncated = rows.length > MOBILE_RECEIVABLE_LIMIT;
  const window = truncated ? rows.slice(0, MOBILE_RECEIVABLE_LIMIT) : rows;

  const receivables = window.map((row) => {
    const money = operationalMoney(row);
    return {
      loadId: row.id,
      loadNumber: row.loadNumber,
      customerName: row.customer?.name ?? null,
      state: invoiceState(row),
      invoiceNumber: row.financials?.invoiceNumber ?? null,
      grossCents: money?.gross ?? 0,
      // Copied, never coalesced: null is UNKNOWN, not zero (C-5).
      paidCents: row.financials?.paidAmountCents ?? null,
      dueDay: row.financials?.dueDate
        ? toDayStringUTC(row.financials.dueDate)
        : null,
      daysOverdue: daysOverdue(row.financials?.dueDate ?? null, now),
      isCod: isCodLoad(row),
    } satisfies MobileReceivable;
  });

  return { receivables, truncated };
}

/**
 * Office money summary for one org, aggregated from the same window the
 * receivables list shows so the headline figures and the rows can never
 * disagree.
 */
export async function readMobileFinanceSummary(
  orgId: string,
  now: Date = new Date()
): Promise<MobileFinanceSummary> {
  const { receivables, truncated } = await readMobileReceivables(orgId, now);

  let openReceivableCents = 0;
  let overdueCents = 0;
  let overdueCount = 0;

  for (const row of receivables) {
    openReceivableCents += row.grossCents;
    if ((row.daysOverdue ?? 0) > 0) {
      overdueCents += row.grossCents;
      overdueCount += 1;
    }
  }

  const paidThisPeriodCents = await readPaidThisPeriodCents(orgId, now);

  return {
    openReceivableCents,
    overdueCents,
    paidThisPeriodCents,
    openCount: receivables.length,
    overdueCount,
    truncated,
  };
}

/** Cents measured as received in the current calendar month (UTC). Sums only
 *  MEASURED amounts: a Paid row with a null `paidAmountCents` contributes
 *  nothing rather than a fabricated gross (C-5). COD is excluded here too, so
 *  this figure is comparable with the open/overdue totals beside it. */
async function readPaidThisPeriodCents(
  orgId: string,
  now: Date
): Promise<number> {
  const monthStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)
  );
  const rows = await withOrg(orgId, (tx) =>
    tx.financials.findMany({
      where: {
        orgId,
        invoiceStatus: "Paid",
        paidDate: { gte: monthStart },
        // An unmeasured amount must contribute nothing rather than a fabricated
        // gross (C-5), so dropping NULL rows here is exactly the intent.
        paidAmountCents: { not: null }, // prisma-not-ok: nullable, NULL-exclusion intended
        // prisma-not-ok: Load.paymentMethod is `String @default("BILL")`, NON-nullable.
        load: { is: { paymentMethod: { notIn: ["COP", "COD"] } } },
      },
      select: { paidAmountCents: true },
    })
  );
  return rows.reduce((sum, row) => sum + (row.paidAmountCents ?? 0), 0);
}

export type MobileLoadFinanceResult =
  | { status: "ok"; finance: MobileLoadFinance }
  | { status: "not_found" };

/**
 * Per-load money detail. `canMarkPaid` / `canConfirmCod` are advisory flags for
 * drawing controls; every mutation route re-checks capability and state
 * server-side regardless (C-2).
 */
export async function readMobileLoadFinance(
  orgId: string,
  loadId: string,
  options: { canManageMoney: boolean }
): Promise<MobileLoadFinanceResult> {
  const row = (await withOrg(orgId, (tx) =>
    tx.load.findFirst({
      where: { id: loadId, orgId },
      select: MONEY_SELECT,
    })
  )) as MoneyRow | null;

  if (!row) return { status: "not_found" };

  const money = operationalMoney(row);
  const trip = row.tripLoads[0]?.trip ?? null;
  const state = invoiceState(row);
  const billed = isBilled(
    row.financials?.invoiceNumber ?? null,
    row.financials?.invoiceStatus ?? null
  );

  // Delegate to the SHARED eligibility predicate rather than re-deriving the
  // rule. An earlier draft here checked only `billed && state !== "Paid"`, which
  // silently dropped the COD refusal that `markPaidIneligibleReason` enforces —
  // COD never enters the invoice lifecycle, so there is no receivable to mark
  // paid. The receivables list excludes COD, so the gap was invisible from the
  // list, but this per-load read accepts ANY loadId. Web and mobile now answer
  // "can I mark this paid?" from one function (C-2).
  const ineligible = markPaidIneligibleReason({
    paymentMethod: row.paymentMethod,
    invoiceNumber: row.financials?.invoiceNumber ?? null,
    invoiceStatus: row.financials?.invoiceStatus ?? null,
    billed,
  });

  return {
    status: "ok",
    finance: {
      loadId: row.id,
      loadNumber: row.loadNumber,
      customerName: row.customer?.name ?? null,
      state,
      invoiceNumber: row.financials?.invoiceNumber ?? null,
      executionScope: trip ? "trip" : "directLoad",
      tripId: trip?.id ?? null,
      tripNumber: trip?.tripNumber ?? null,
      grossCents: money?.gross ?? null,
      driverPayCents: trip ? null : (money?.driverPay ?? null),
      netCents: trip ? null : (money?.net ?? null),
      paidCents: row.financials?.paidAmountCents ?? null,
      paidDay: row.financials?.paidDate
        ? toDayStringUTC(row.financials.paidDate)
        : null,
      dueDay: row.financials?.dueDate
        ? toDayStringUTC(row.financials.dueDate)
        : null,
      paymentReference: row.financials?.paymentReference ?? null,
      isCod: isCodLoad(row),
      // Explicit contractual amount wins; only legacy COD inherits gross.
      codAmountCents: collectionDueCents({ ...row, paymentMethod: row.paymentMethod ?? "BILL" }),
      paymentMethod: row.paymentMethod,
      collectionStage: collectionStageForMethod(row.paymentMethod),
      canMarkPaid: options.canManageMoney && ineligible === null,
      // Only report a reason the LOAD carries. Lacking `money.manage` is a
      // property of the actor, not the load, and labelling it "Already paid"
      // would be a lie.
      markPaidBlockedReason: options.canManageMoney ? ineligible : null,
    },
  };
}
