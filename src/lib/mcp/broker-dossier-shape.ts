import { dayNumberUTC, startOfDayUTC } from "@/lib/date-utils";
import { countsForInvoiceAr, invoiceArForLoad, invoiceOwnerRows, isOpenInvoiceAr } from "@/lib/invoice-ar";
import {
  mcpDeepLink,
  wrapUntrustedContent,
} from "@/lib/mcp/envelope";
import { formatUSD, invoiceFaceValueCents } from "@/lib/money";
import { invoiceArBalanceCents } from "@/lib/payments/payment-view";
import { dunningOutcomeMeaning } from "@/lib/ar-agent/outcome";

const NESTED_LIMIT = 20;

type DateValue = Date | string;

interface DossierInvoice {
  grossRate: number;
  invoiceAccessorialCents?: number | null;
  paidAmountCents: number | null;
  writeOffCents?: number | null;
  invoiceStatus: string;
  invoiceNumber: string | null;
  dueDate: DateValue | null;
  invoiceVoidedAt?: DateValue | null;
  invoicedAt: DateValue | null;
  paidDate: DateValue | null;
}

interface DossierOrder {
  id: string;
  paymentMethod: string;
  voidedAt: DateValue | null;
  financials: DossierInvoice | null;
  loads: readonly { id: string; status: string }[];
}

export interface DossierCustomer {
  id: string;
  name: string;
  status: string;
  paymentTerms: string | null;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  orders: readonly DossierOrder[];
}

export interface DossierLoad {
  id: string;
  orderId: string | null;
  loadNumber: string | null;
  status: string;
  origin: string;
  destination: string;
  paymentMethod: string;
  createdAt: DateValue;
  financials: (DossierInvoice & {
    id: string;
    driverPay: number;
    netProfit: number;
  }) | null;
  compensation: {
    allocatedGrossCents: number;
    driverPayCents: number;
    netProfitCents: number;
    allocationStatus: string;
  } | null;
  order: { financials: DossierInvoice | null } | null;
}

export interface DossierChase {
  id: string;
  sentAt: DateValue;
  level: number;
  channel: string;
  outcome: string;
}

export interface DossierFollowUp {
  id: string;
  kind: string;
  pausedUntil: DateValue;
  promisedDate: DateValue | null;
  status: string;
  createdAt: DateValue;
}

export interface BrokerDossierSources {
  customer: DossierCustomer;
  loads: readonly DossierLoad[];
  chases: readonly DossierChase[];
  followUps: readonly DossierFollowUp[];
}

interface InvoiceRecord {
  orderId: string | null;
  loadId: string | null;
  financials: DossierInvoice;
}

export const BROKER_DOSSIER_OUTPUT_ALLOWLIST = [
  "item.result",
  "item.customerId",
  "item.brokerName",
  "item.brokerStatus",
  "item.paymentTerms",
  "item.contacts.contactNameAvailable",
  "item.contacts.accountingEmailAvailable",
  "item.contacts.phoneAvailable",
  "item.contacts.deepLink",
  "item.ar.openInvoiceCount",
  "item.ar.outstandingCents",
  "item.ar.outstandingFormatted",
  "item.ar.pastDueInvoiceCount",
  "item.ar.pastDueCents",
  "item.ar.pastDueFormatted",
  "item.ar.oldestPastDueDays",
  "item.ar.aging.currentCents",
  "item.ar.aging.currentFormatted",
  "item.ar.aging.d31To60Cents",
  "item.ar.aging.d31To60Formatted",
  "item.ar.aging.d61To90Cents",
  "item.ar.aging.d61To90Formatted",
  "item.ar.aging.d90PlusCents",
  "item.ar.aging.d90PlusFormatted",
  "item.paymentBehavior.paidInvoiceCount",
  "item.paymentBehavior.daysToPaySampleCount",
  "item.paymentBehavior.averageDaysToPay",
  "item.paymentBehavior.daysLateSampleCount",
  "item.paymentBehavior.averageDaysLate",
  "item.paymentBehavior.onTimePercent",
  "item.paymentBehavior.lastPaidDate",
  "item.openLoads.items.loadId",
  "item.openLoads.items.loadNumber",
  "item.openLoads.items.status",
  "item.openLoads.items.origin",
  "item.openLoads.items.destination",
  "item.openLoads.items.invoiceStatus",
  "item.openLoads.items.dueDate",
  "item.openLoads.items.daysPastDue",
  "item.openLoads.items.grossCents",
  "item.openLoads.items.grossFormatted",
  "item.openLoads.items.deepLink",
  "item.openLoads.returned",
  "item.openLoads.totalCount",
  "item.openLoads.truncated",
  "item.openLoads.totals.grossCents",
  "item.openLoads.totals.grossFormatted",
  "item.openLoads.totals.pastDueCents",
  "item.openLoads.totals.pastDueFormatted",
  "item.paymentHistory.items.orderId",
  "item.paymentHistory.items.invoiceNumber",
  "item.paymentHistory.items.invoicedAt",
  "item.paymentHistory.items.dueDate",
  "item.paymentHistory.items.paidDate",
  "item.paymentHistory.items.daysToPay",
  "item.paymentHistory.items.daysLate",
  "item.paymentHistory.items.billedCents",
  "item.paymentHistory.items.billedFormatted",
  "item.paymentHistory.items.receivedKnown",
  "item.paymentHistory.items.receivedCents",
  "item.paymentHistory.items.receivedFormatted",
  "item.paymentHistory.items.deepLink",
  "item.paymentHistory.returned",
  "item.paymentHistory.totalCount",
  "item.paymentHistory.truncated",
  "item.paymentHistory.totals.billedCents",
  "item.paymentHistory.totals.billedFormatted",
  "item.paymentHistory.totals.knownReceivedCents",
  "item.paymentHistory.totals.knownReceivedFormatted",
  "item.paymentHistory.totals.knownReceivedCount",
  "item.lastChase.exists",
  "item.lastChase.sentAt",
  "item.lastChase.level",
  "item.lastChase.channel",
  "item.lastChase.outcome",
  "item.lastChase.outcomeMeaning",
  "item.activeFollowUp.exists",
  "item.activeFollowUp.kind",
  "item.activeFollowUp.pausedUntil",
  "item.activeFollowUp.promisedDate",
  "item.remittanceProfile.status",
  "item.remittanceProfile.reasonCode",
  "asOf",
  "deepLink",
] as const;

function date(value: DateValue | null | undefined): Date | null {
  if (value == null) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function iso(value: DateValue | null | undefined): string | null {
  return date(value)?.toISOString() ?? null;
}

function dayDifference(
  later: DateValue | null,
  earlier: DateValue | null
): number | null {
  const laterDate = date(later);
  const earlierDate = date(earlier);
  return laterDate && earlierDate
    ? dayNumberUTC(laterDate) - dayNumberUTC(earlierDate)
    : null;
}

function wrapped(value: string | null): string | null {
  return value == null ? null : wrapUntrustedContent(value);
}

function hasText(value: string | null): boolean {
  return value != null && value.trim().length > 0;
}

function average(values: readonly number[]): number | null {
  return values.length === 0
    ? null
    : Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function newest<T extends { id: string }>(
  rows: readonly T[],
  dateOf: (row: T) => DateValue
): T[] {
  return [...rows].sort(
    (left, right) =>
      new Date(dateOf(right)).getTime() - new Date(dateOf(left)).getTime() ||
      right.id.localeCompare(left.id)
  );
}

function canonicalInvoices(sources: BrokerDossierSources): InvoiceRecord[] {
  return invoiceOwnerRows(sources.loads).filter(countsForInvoiceAr).map(load => ({
    orderId: load.orderId, loadId: load.id, financials: load.financials!,
  }));
}

function shapeAr(invoices: readonly InvoiceRecord[], asOf: Date) {
  const today = dayNumberUTC(asOf);
  const aging = { currentCents: 0, d31To60Cents: 0, d61To90Cents: 0, d90PlusCents: 0 };
  let openInvoiceCount = 0;
  let outstandingCents = 0;
  let pastDueInvoiceCount = 0;
  let pastDueCents = 0;
  let oldestPastDueDays = 0;

  for (const { financials } of invoices) {
    if (!isOpenInvoiceAr({ financials })) continue;
    const openCents = invoiceArBalanceCents(
      financials.grossRate,
      financials.paidAmountCents,
      financials.writeOffCents ?? null,
      financials.invoiceAccessorialCents ?? 0,
    );
    openInvoiceCount += 1;
    outstandingCents += openCents;
    const dueDate = date(financials.dueDate);
    const daysPastDue = dueDate ? today - dayNumberUTC(dueDate) : 0;
    if (daysPastDue <= 30) aging.currentCents += openCents;
    else if (daysPastDue <= 60) aging.d31To60Cents += openCents;
    else if (daysPastDue <= 90) aging.d61To90Cents += openCents;
    else aging.d90PlusCents += openCents;
    if (daysPastDue <= 0) continue;
    pastDueInvoiceCount += 1;
    pastDueCents += openCents;
    oldestPastDueDays = Math.max(oldestPastDueDays, daysPastDue);
  }

  return {
    openInvoiceCount,
    outstandingCents,
    outstandingFormatted: formatUSD(outstandingCents),
    pastDueInvoiceCount,
    pastDueCents,
    pastDueFormatted: formatUSD(pastDueCents),
    oldestPastDueDays,
    aging: {
      ...aging,
      currentFormatted: formatUSD(aging.currentCents),
      d31To60Formatted: formatUSD(aging.d31To60Cents),
      d61To90Formatted: formatUSD(aging.d61To90Cents),
      d90PlusFormatted: formatUSD(aging.d90PlusCents),
    },
  };
}

/** Pure canonical-order projection; legacy Financials is read only at orderId=null. */
export function shapeBrokerDossier(
  sources: BrokerDossierSources,
  asOf: Date
) {
  const { customer } = sources;
  const invoices = canonicalInvoices(sources);
  const rootDeepLink = mcpDeepLink(
    `/billing?q=${encodeURIComponent(customer.name)}`
  );
  const today = dayNumberUTC(asOf);

  const allOpenLoads = newest(
    invoiceOwnerRows(sources.loads).filter(isOpenInvoiceAr),
    load => load.createdAt,
  ).flatMap(load => {
    const invoice = load.financials!;
    const balance = invoiceArForLoad(load);
    const dueDate = date(invoice?.dueDate);
    const daysPastDue = dueDate
      ? Math.max(0, today - dayNumberUTC(dueDate))
      : 0;
    return [
      {
        loadId: load.id,
        loadNumber: wrapped(load.loadNumber),
        status: load.status,
        origin: wrapUntrustedContent(load.origin),
        destination: wrapUntrustedContent(load.destination),
        invoiceStatus: invoice?.invoiceStatus ?? null,
        dueDate: iso(invoice?.dueDate),
        daysPastDue,
        grossCents: balance,
        grossFormatted: formatUSD(balance),
        deepLink: mcpDeepLink(
          `/billing?load=${encodeURIComponent(load.id)}`
        ),
      },
    ];
  });
  const openGross = allOpenLoads.reduce((sum, row) => sum + row.grossCents, 0);
  const openPastDue = allOpenLoads.reduce(
    (sum, row) => sum + (row.daysPastDue > 0 ? row.grossCents : 0),
    0
  );

  const paidInvoices = invoices.filter(
    ({ financials }) => financials.invoiceStatus === "Paid"
  );
  const daysToPay = paidInvoices.flatMap(({ financials }) => {
    const value = dayDifference(financials.paidDate, financials.invoicedAt);
    return value == null ? [] : [value];
  });
  const daysLate = paidInvoices.flatMap(({ financials }) => {
    const value = dayDifference(financials.paidDate, financials.dueDate);
    return value == null ? [] : [value];
  });
  const lastPaid = paidInvoices
    .map(({ financials }) => date(financials.paidDate))
    .filter((value): value is Date => value != null)
    .sort((left, right) => right.getTime() - left.getTime())[0];

  const allHistory = [...paidInvoices]
    .sort(
      (left, right) =>
        (date(right.financials.paidDate)?.getTime() ?? 0) -
          (date(left.financials.paidDate)?.getTime() ?? 0) ||
        (right.orderId ?? right.loadId ?? "").localeCompare(
          left.orderId ?? left.loadId ?? ""
        )
    )
    .map((row) => {
      const { financials } = row;
      return {
        orderId: row.orderId,
        invoiceNumber: wrapped(financials.invoiceNumber),
        invoicedAt: iso(financials.invoicedAt),
        dueDate: iso(financials.dueDate),
        paidDate: iso(financials.paidDate),
        daysToPay: dayDifference(financials.paidDate, financials.invoicedAt),
        daysLate: dayDifference(financials.paidDate, financials.dueDate),
        billedCents: invoiceFaceValueCents(
          financials.grossRate,
          financials.invoiceAccessorialCents ?? 0,
        ),
        billedFormatted: formatUSD(invoiceFaceValueCents(
          financials.grossRate,
          financials.invoiceAccessorialCents ?? 0,
        )),
        receivedKnown: financials.paidAmountCents != null,
        ...(financials.paidAmountCents == null
          ? {}
          : {
              receivedCents: financials.paidAmountCents,
              receivedFormatted: formatUSD(financials.paidAmountCents),
            }),
        deepLink: row.loadId
          ? mcpDeepLink(`/billing?load=${encodeURIComponent(row.loadId)}`)
          : rootDeepLink,
      };
    });
  const billedTotal = allHistory.reduce((sum, row) => sum + row.billedCents, 0);
  const knownReceived = allHistory.reduce(
    (totals, row) => ({
      cents: totals.cents + (row.receivedCents ?? 0),
      count: totals.count + (row.receivedKnown ? 1 : 0),
    }),
    { cents: 0, count: 0 }
  );
  const lastChase = newest(sources.chases, (row) => row.sentAt)[0];
  const followUpCutoff = startOfDayUTC(asOf).getTime();
  const activeFollowUp = newest(
    sources.followUps.filter(
      (row) =>
        row.status === "active" &&
        (date(row.pausedUntil)?.getTime() ?? 0) >= followUpCutoff
    ),
    (row) => row.createdAt
  )[0];

  return {
    result: "ok",
    customerId: customer.id,
    brokerName: wrapUntrustedContent(customer.name),
    brokerStatus: customer.status,
    paymentTerms: wrapped(customer.paymentTerms),
    contacts: {
      contactNameAvailable: hasText(customer.contactName),
      accountingEmailAvailable: hasText(customer.email),
      phoneAvailable: hasText(customer.phone),
      deepLink: mcpDeepLink(
        `/customers?q=${encodeURIComponent(customer.name)}`
      ),
    },
    ar: shapeAr(invoices, asOf),
    paymentBehavior: {
      paidInvoiceCount: paidInvoices.length,
      daysToPaySampleCount: daysToPay.length,
      averageDaysToPay: average(daysToPay),
      daysLateSampleCount: daysLate.length,
      averageDaysLate: average(daysLate),
      onTimePercent:
        daysLate.length === 0
          ? null
          : Math.round(
              (daysLate.filter((value) => value <= 0).length /
                daysLate.length) *
                100
            ),
      lastPaidDate: lastPaid?.toISOString() ?? null,
    },
    openLoads: {
      items: allOpenLoads.slice(0, NESTED_LIMIT),
      returned: Math.min(allOpenLoads.length, NESTED_LIMIT),
      totalCount: allOpenLoads.length,
      truncated: allOpenLoads.length > NESTED_LIMIT,
      totals: {
        grossCents: openGross,
        grossFormatted: formatUSD(openGross),
        pastDueCents: openPastDue,
        pastDueFormatted: formatUSD(openPastDue),
      },
    },
    paymentHistory: {
      items: allHistory.slice(0, NESTED_LIMIT),
      returned: Math.min(allHistory.length, NESTED_LIMIT),
      totalCount: allHistory.length,
      truncated: allHistory.length > NESTED_LIMIT,
      totals: {
        billedCents: billedTotal,
        billedFormatted: formatUSD(billedTotal),
        knownReceivedCents: knownReceived.cents,
        knownReceivedFormatted: formatUSD(knownReceived.cents),
        knownReceivedCount: knownReceived.count,
      },
    },
    lastChase: {
      exists: lastChase != null,
      sentAt: iso(lastChase?.sentAt),
      level: lastChase?.level ?? null,
      channel: lastChase?.channel ?? null,
      outcome: lastChase?.outcome ?? null,
      // R2 (F-Δ3): the raw literal shipped unlabeled invites an assistant to read
      // `accepted` as "delivered". One machine-readable sentence per value is what
      // stops that — and it is also what makes the deliberately UNFILTERED
      // `take: 1` query above readable: `lastChase` is the genuinely most recent
      // event, so it can legitimately be a NON-chase (`not-sent`, `failed`, either
      // skip). The meaning string says which, in words, rather than leaving the
      // reader to infer "we chased them" from the field's name.
      outcomeMeaning: lastChase ? dunningOutcomeMeaning(lastChase.outcome) : null,
    },
    activeFollowUp: {
      exists: activeFollowUp != null,
      kind: activeFollowUp?.kind ?? null,
      pausedUntil: iso(activeFollowUp?.pausedUntil),
      promisedDate: iso(activeFollowUp?.promisedDate),
    },
    remittanceProfile: {
      status: "deferred",
      reasonCode: "cookbook_unavailable",
    },
  };
}
