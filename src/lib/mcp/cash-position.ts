import { isDriverCollectionMethod } from "@/lib/collection-method";
import { dayNumberUTC } from "@/lib/date-utils";
import { operationalMoney } from "@/lib/load-money";
import { formatUSD, MoneyError } from "@/lib/money";
import { invoiceArForLoad, invoiceOwnerRows, isOpenInvoiceAr } from "@/lib/invoice-ar";
import { isEarningKind } from "@/lib/settlement-kinds";

type DateValue = Date | string;

interface InvoiceLifecycle {
  invoiceStatus: string;
  invoiceAccessorialCents?: number | null;
  dueDate: DateValue | null;
  paidDate?: DateValue | null;
}

export interface McpCashLoad {
  id: string;
  orderId: string | null;
  status: string;
  driverId: string | null;
  pickupDate: DateValue | null;
  deliveryDate: DateValue | null;
  paymentMethod: string | null;
  settledOnSettlementId: string | null;
  tripId: string | null;
  financials: (InvoiceLifecycle & {
    id?: string;
    invoiceNumber?: string | null;
    invoiceVoidedAt?: Date | string | null;
    invoicedAt?: DateValue | null;
    paidAmountCents?: number | null;
    writeOffCents?: number | null;
    grossRate: number;
    driverPay: number;
    netProfit: number;
  }) | null;
  compensation: {
    allocatedGrossCents: number;
    driverPayCents: number;
    netProfitCents: number;
    allocationStatus: string;
  } | null;
  order: { financials: InvoiceLifecycle | null } | null;
}

export interface McpCashCollection {
  loadId: string;
  amountCents: number;
}

export interface McpCashSettlement {
  status: string;
  ledgerVersion: number | null;
  payoutCents: number;
  lines: readonly {
    kind: string;
    amountCents: number;
    waivedAt: DateValue | null;
  }[];
}

export interface McpCashTrip {
  id: string;
  status: string;
  settledOnSettlementId: string | null;
  compensations: readonly { driverPayCents: number }[];
}

export interface McpCashInputs {
  loads: readonly McpCashLoad[];
  codCollections: readonly McpCashCollection[];
  settlements: readonly McpCashSettlement[];
  trips: readonly McpCashTrip[];
}

function assertCents(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new MoneyError(`${label} must be non-negative safe integer cents`);
  }
  return value;
}

/**
 * Legacy settlement rows predate the frozen payout ledger. Their payable is
 * still derived from immutable line magnitudes: every EARNING line adds, every
 * unwaived deduction/advance/COD line subtracts. Cash position clamps a negative
 * carry to zero because it is not cash payable in the current period.
 *
 * The earning test must stay in step with computePayable — this is a deliberate
 * duplicate of that reduce (the MCP read path takes a different row shape), so
 * both ask isEarningKind rather than each hardcoding a literal.
 */
export function settlementCashPayableCents(
  settlement: McpCashSettlement
): number {
  if (settlement.status !== "Finalized") return 0;
  if (settlement.ledgerVersion === 1) {
    return Math.max(
      0,
      assertCents(settlement.payoutCents, "Settlement payout")
    );
  }
  const signed = settlement.lines.reduce((sum, line) => {
    const amount = assertCents(line.amountCents, "Settlement line amount");
    const earning = isEarningKind(line.kind);
    if (!earning && line.waivedAt != null) return sum;
    return earning ? sum + amount : sum - amount;
  }, 0);
  return Math.max(0, signed);
}

/** Keep invoice-owning Financials separate from operational compensation. */
export function mcpCashMetricLoads(loads: readonly McpCashLoad[]) {
  return [...loads];
}

export type McpCodCoverage = "complete" | "partial" | "none_reported";

export function shapeMcpCashPosition(
  input: McpCashInputs,
  asOf: Date
) {
  const today = dayNumberUTC(asOf);
  let pastDueCents = 0;
  let dueWithin7Cents = 0;
  let due8To30Cents = 0;
  let due31PlusCents = 0;
  let noDueDateCents = 0;
  let openInvoiceCount = 0;

  let deliveredUnsettledDirectPayCents = 0;

  for (const load of input.loads) {
    const money = operationalMoney(load);
    if (
      load.status === "Delivered" &&
      !load.settledOnSettlementId &&
      load.tripId == null &&
      money
    ) {
      deliveredUnsettledDirectPayCents += assertCents(
        money.driverPay,
        "Direct Load driver pay"
      );
    }

  }

  for (const load of invoiceOwnerRows(input.loads)) {
    if (!isOpenInvoiceAr(load)) continue;
    const invoice = load.financials!;
    openInvoiceCount += 1;
    const gross = invoiceArForLoad(load);
    if (!invoice.dueDate) {
      noDueDateCents += gross;
      continue;
    }

    const dueDate = new Date(invoice.dueDate);
    if (Number.isNaN(dueDate.getTime())) {
      noDueDateCents += gross;
      continue;
    }
    const daysUntil = dayNumberUTC(dueDate) - today;
    if (daysUntil < 0) pastDueCents += gross;
    else if (daysUntil <= 7) dueWithin7Cents += gross;
    else if (daysUntil <= 30) due8To30Cents += gross;
    else due31PlusCents += gross;
  }

  const collectionByLoad = new Map(
    input.codCollections.map((row) => [row.loadId, row] as const)
  );
  let knownOutstandingCents = 0;
  let reportedLoadCount = 0;
  let unreportedDeliveredLoadCount = 0;
  for (const load of input.loads) {
    if (
      !isDriverCollectionMethod(load.paymentMethod) ||
      load.status !== "Delivered" ||
      load.settledOnSettlementId
    ) {
      continue;
    }
    const collection = collectionByLoad.get(load.id);
    if (!collection) {
      unreportedDeliveredLoadCount += 1;
      continue;
    }
    reportedLoadCount += 1;
    knownOutstandingCents += assertCents(
      collection.amountCents,
      "COD collection"
    );
  }

  const finalizedSettlementPayableCents = input.settlements.reduce(
    (sum, settlement) => sum + settlementCashPayableCents(settlement),
    0
  );
  let completedUnsettledTripPayCents = 0;
  let confirmedCompletedTripCount = 0;
  let unconfirmedCompletedTripCount = 0;
  for (const trip of input.trips) {
    if (trip.status !== "Completed" || trip.settledOnSettlementId != null) continue;
    if (trip.compensations.length > 1) {
      throw new MoneyError(`Trip ${trip.id} has more than one Confirmed compensation`);
    }
    const compensation = trip.compensations[0] ?? null;
    if (!compensation) {
      unconfirmedCompletedTripCount += 1;
      continue;
    }
    confirmedCompletedTripCount += 1;
    completedUnsettledTripPayCents += assertCents(
      compensation.driverPayCents,
      "Trip driver pay"
    );
  }
  const deliveredUnsettledDriverPayCents =
    deliveredUnsettledDirectPayCents + completedUnsettledTripPayCents;
  const totalDriverPayableCents =
    deliveredUnsettledDriverPayCents + finalizedSettlementPayableCents;
  const outstandingCents =
    pastDueCents +
    dueWithin7Cents +
    due8To30Cents +
    due31PlusCents +
    noDueDateCents;
  const netKnownCents =
    outstandingCents + knownOutstandingCents - totalDriverPayableCents;
  const coverage: McpCodCoverage =
    unreportedDeliveredLoadCount === 0
      ? "complete"
      : reportedLoadCount === 0
        ? "none_reported"
        : "partial";

  return {
    receivables: {
      pastDueCents,
      pastDueFormatted: formatUSD(pastDueCents),
      dueWithin7Cents,
      dueWithin7Formatted: formatUSD(dueWithin7Cents),
      due8To30Cents,
      due8To30Formatted: formatUSD(due8To30Cents),
      due31PlusCents,
      due31PlusFormatted: formatUSD(due31PlusCents),
      noDueDateCents,
      noDueDateFormatted: formatUSD(noDueDateCents),
      outstandingCents,
      outstandingFormatted: formatUSD(outstandingCents),
      openInvoiceCount,
    },
    cod: {
      knownOutstandingCents,
      knownOutstandingFormatted: formatUSD(knownOutstandingCents),
      reportedLoadCount,
      unreportedDeliveredLoadCount,
      coverage,
    },
    payables: {
      deliveredUnsettledDirectPayCents,
      deliveredUnsettledDirectPayFormatted: formatUSD(
        deliveredUnsettledDirectPayCents
      ),
      completedUnsettledTripPayCents,
      completedUnsettledTripPayFormatted: formatUSD(
        completedUnsettledTripPayCents
      ),
      confirmedCompletedTripCount,
      unconfirmedCompletedTripCount,
      tripPayCoverage:
        unconfirmedCompletedTripCount === 0
          ? "complete"
          : confirmedCompletedTripCount === 0
            ? "none_reported"
            : "partial",
      deliveredUnsettledDriverPayCents,
      deliveredUnsettledDriverPayFormatted: formatUSD(
        deliveredUnsettledDriverPayCents
      ),
      finalizedSettlementPayableCents,
      finalizedSettlementPayableFormatted: formatUSD(
        finalizedSettlementPayableCents
      ),
      totalDriverPayableCents,
      totalDriverPayableFormatted: formatUSD(totalDriverPayableCents),
    },
    netKnownCents,
    netKnownFormatted: formatUSD(netKnownCents),
    formula:
      "outstanding AR + known reported COD - known direct-load and completed-Trip driver pay - finalized unpaid settlement payables",
  };
}
