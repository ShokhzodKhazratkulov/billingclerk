/**
 * One pure row-to-facts adapter shared by the scheduled verification pass and
 * the decide-time money guard. Keeping split-order semantics here prevents the
 * card producer and the money action from answering different questions.
 */
import { parseDocIdentity, parseDocVerification } from "./document-facts";
import type { AuditFact, LoadFacts } from "./checks";

interface DocumentRow {
  id: string;
  filename: string | null;
  kind: string;
  parsedGrossCents: number | null;
  parsedData: unknown;
  verification: unknown;
  createdAt: Date;
}

interface OrderLoadRow {
  id: string;
  splitSequence: number;
  status: string;
  documents: readonly DocumentRow[];
}

export interface VerificationLoadRow {
  id: string;
  loadNumber: string | null;
  customerName: string;
  status: string;
  createdAt: Date;
  vin: string | null;
  origin: string;
  destination: string;
  financials: { grossRate: number; invoiceStatus: string; invoiceNumber: string | null } | null;
  documents: readonly DocumentRow[];
  order: {
    id: string;
    financials: { grossRate: number; invoiceStatus: string; invoiceNumber: string | null } | null;
    vehicles: readonly { rawVin: string | null }[];
    loads: readonly OrderLoadRow[];
  } | null;
}

function primaryOrderLoadId(loads: readonly OrderLoadRow[]): string | null {
  let primary: OrderLoadRow | null = null;
  for (const load of loads) {
    if (
      primary === null ||
      load.splitSequence < primary.splitSequence ||
      (load.splitSequence === primary.splitSequence && load.id < primary.id)
    ) {
      primary = load;
    }
  }
  return primary?.id ?? null;
}

function documentFacts(rows: readonly DocumentRow[]) {
  return rows.map((document) => ({
    id: document.id,
    filename: document.filename,
    kind: document.kind,
    parsedGrossCents: document.parsedGrossCents,
    createdAt: document.createdAt,
    ...parseDocIdentity(document.parsedData),
    ...parseDocVerification(document.verification),
  }));
}

/**
 * Commercial truth is order-scoped. A split creates multiple driver-load
 * allocations while retaining one Billing order and one source rate. The
 * producer therefore compares the shared rate confirmation with
 * OrderFinancials.grossRate and emits at most one card for the order.
 */
export function verificationFactsFromRow(
  row: VerificationLoadRow,
  audits: readonly AuditFact[]
): LoadFacts {
  const orderLoads = row.order?.loads ?? [];
  const isSplitOrder = orderLoads.length > 1;
  const orderDocuments = row.order
    ? orderLoads.flatMap((load) => [...load.documents])
    : [];
  const financials = row.order?.financials ?? row.financials;
  if (financials === null || !Number.isInteger(financials.grossRate)) {
    throw new Error(`verificationFactsFromRow: load ${row.id} has no integer commercial gross`);
  }

  // A split order is not ready for an order-level missing-document task until
  // every driver leg is delivered. This is intentionally conservative.
  const loadStatus = isSplitOrder
    ? orderLoads.every((load) => load.status === "Delivered")
      ? "Delivered"
      : "Pending"
    : row.status;

  return {
    loadId: row.id,
    orderId: row.order?.id ?? null,
    loadNumber: row.loadNumber,
    customerName: row.customerName,
    loadStatus,
    invoiceStatus: financials.invoiceStatus,
    invoiceNumber: financials.invoiceNumber,
    loadCreatedAt: row.createdAt,
    currentGrossCents: financials.grossRate,
    isSplitOrder,
    isPrimaryOrderLoad:
      !isSplitOrder || primaryOrderLoadId(orderLoads) === row.id,
    vin: row.vin,
    vins: row.order?.vehicles.map((vehicle) => vehicle.rawVin),
    origin: row.origin,
    destination: row.destination,
    documents: documentFacts(row.order ? orderDocuments : row.documents),
    audits: [...audits],
  };
}
