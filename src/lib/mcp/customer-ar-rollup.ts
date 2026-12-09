import { invoiceArForLoad, invoiceOwnerRows, isOpenInvoiceAr } from "@/lib/invoice-ar";
import { dayNumberUTC } from "@/lib/date-utils";

type DateValue = Date | string;

export interface McpCustomerArLoadSource {
  status: string;
  paymentMethod: string | null;
  financials: {
    id?: string;
    invoiceNumber?: string | null;
    invoiceVoidedAt?: Date | string | null;
    invoicedAt?: DateValue | null;
    grossRate: number;
    invoiceAccessorialCents?: number | null;
    invoiceStatus: string;
    dueDate: DateValue | null;
    paidAmountCents?: number | null;
    writeOffCents?: number | null;
  } | null;
}

export interface McpCustomerArSource {
  id: string;
  name: string;
  loads: readonly McpCustomerArLoadSource[];
}

export interface McpCustomerArRow {
  customerId: string;
  brokerName: string;
  openInvoiceCount: number;
  openArCents: number;
  pastDueInvoiceCount: number;
  pastDueCents: number;
  oldestPastDueDays: number;
}

/**
 * Pure projection of the exact facts the live `/api/customers?ar=1` call list
 * ranks by. Keep this intentionally narrow: MCP does not need the contact PII,
 * payment references, or drill-down rows returned by the broader UI rollup.
 */
export function shapeMcpCustomerArRollup(
  customers: readonly McpCustomerArSource[],
  asOf: Date
): McpCustomerArRow[] {
  const today = dayNumberUTC(asOf);
  const rows = customers.map((customer) => {
    let openInvoiceCount = 0;
    let openArCents = 0;
    let pastDueInvoiceCount = 0;
    let pastDueCents = 0;
    let oldestPastDueDays = 0;

    for (const load of invoiceOwnerRows(customer.loads)) {
      const financials = load.financials;
      if (!financials || !isOpenInvoiceAr(load)) continue;
      const openCents = invoiceArForLoad(load);
      openInvoiceCount += 1;
      openArCents += openCents;
      if (!financials.dueDate) continue;

      const dueDate = new Date(financials.dueDate);
      if (Number.isNaN(dueDate.getTime())) continue;
      const daysPastDue = today - dayNumberUTC(dueDate);
      if (daysPastDue <= 0) continue;

      pastDueInvoiceCount += 1;
      pastDueCents += openCents;
      oldestPastDueDays = Math.max(oldestPastDueDays, daysPastDue);
    }

    return {
      customerId: customer.id,
      brokerName: customer.name,
      openInvoiceCount,
      openArCents,
      pastDueInvoiceCount,
      pastDueCents,
      oldestPastDueDays,
    };
  });

  // Exact live UI order: oldest overdue first, then all open AR, then name.
  return rows.sort(
    (left, right) =>
      right.oldestPastDueDays - left.oldestPastDueDays ||
      right.openArCents - left.openArCents ||
      left.brokerName.localeCompare(right.brokerName)
  );
}
