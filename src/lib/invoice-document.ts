/**
 * Invoice document view-model (Phase 7 #5). Assembles the printable invoice for
 * one Financials row: the company header (from the org's Phase 7 #4 branding),
 * the bill-to broker (Customer), the invoice meta (number / dates), and the
 * load line, approved accessorial lines, and total.
 *
 * Money is INTEGER CENTS throughout — the document renders it via formatUSD, the
 * one source of settlement truth (money.ts). Nothing here divides by 100 or
 * re-derives settlement money; invoice total is the stored haul rate plus the
 * approved accessorial projection. Dates are
 * "YYYY-MM-DD" strings, rendered via formatDateUTC (UTC day discipline).
 *
 * Pure builder — the route does the org-scoped DB read and passes the rows in,
 * mirroring buildStatementViewModel in statement.ts.
 */

import { invoiceFaceValueCents } from "@/lib/money";
import type { InvoiceAccessorialLine } from "@/lib/revenue/accessorial-view";

/** Company header block — the org's own identity/branding (Phase 7 #4). */
export interface InvoiceCompany {
  name: string;
  address: string | null;
  phone: string | null;
  usDot: string | null;
  mcNumber: string | null;
  /** Multiline remit-to / payment-instructions block (printed under the total). */
  remitTo: string | null;
  /** True when the org has a logo; the document fetches it via /api/org/logo. */
  hasLogo: boolean;
  /** Short opaque version tag (derived from logoKey) used ONLY as a cache-buster
   *  on the logo <img> src, so a replaced logo isn't served stale from cache.
   *  Not the key itself — no storage pointer leaves the server. */
  logoVersion: string | null;
}

/** Bill-to — the broker/customer the invoice is issued to. */
export interface InvoiceBillTo {
  name: string;
  address: string | null;
  email: string | null;
}

/** The single load line on the invoice. */
export interface InvoiceLine {
  description: string; // "Origin → Destination (load N)"
  vehicle: string | null;
  pickupDate: string | null; // YYYY-MM-DD
  deliveryDate: string | null; // YYYY-MM-DD
  amountCents: number;
}

/** Server-derived factor assignment. The storage key never enters this VM;
 * optional image content is already bounded and resolved by invoice-read.ts. */
export interface InvoiceFactorAssignment {
  name: string;
  remitToAddress: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  noaStampDataUri: string | null;
}

export interface InvoiceVM {
  company: InvoiceCompany;
  billTo: InvoiceBillTo;
  invoiceNumber: string;
  invoiceDate: string | null; // YYYY-MM-DD (invoicedAt, else createdAt)
  dueDate: string | null; // YYYY-MM-DD
  status: string;
  line: InvoiceLine;
  /** Optional for rollback/test compatibility; new builders always provide it. */
  accessorialLines?: InvoiceAccessorialLine[];
  /** Null/absent = remit to the carrier. Present = mandatory factor NOA. */
  factorAssignment?: InvoiceFactorAssignment | null;
  totalCents: number;
}

/** Row inputs the route reads (org-scoped) and hands to the builder. */
export interface BuildInvoiceInput {
  company: InvoiceCompany;
  billTo: InvoiceBillTo;
  invoiceNumber: string;
  invoiceDate: string | null;
  dueDate: string | null;
  status: string;
  load: {
    origin: string;
    destination: string;
    loadNumber: string | null;
    vehicleInfo: string | null;
    pickupDate: string | null;
    deliveryDate: string | null;
  };
  grossRateCents: number;
  invoiceAccessorialCents?: number;
  accessorialLines?: InvoiceAccessorialLine[];
  factorAssignment?: InvoiceFactorAssignment | null;
}

export function buildInvoiceViewModel(input: BuildInvoiceInput): InvoiceVM {
  const { load } = input;
  const description =
    `${load.origin} → ${load.destination}` +
    (load.loadNumber ? ` (load ${load.loadNumber})` : "");

  const accessorialLines = input.accessorialLines ?? [];
  const lineTotal = accessorialLines.reduce(
    (total, accessorial) => invoiceFaceValueCents(total, accessorial.amountCents),
    0,
  );
  const projectedAccessorialCents = input.invoiceAccessorialCents ?? lineTotal;
  if (lineTotal !== projectedAccessorialCents) {
    throw new Error(
      `Invoice accessorial projection mismatch: ledger=${lineTotal}, projection=${projectedAccessorialCents}`,
    );
  }

  return {
    company: input.company,
    billTo: input.billTo,
    invoiceNumber: input.invoiceNumber,
    invoiceDate: input.invoiceDate,
    dueDate: input.dueDate,
    status: input.status,
    line: {
      description,
      vehicle: load.vehicleInfo,
      pickupDate: load.pickupDate,
      deliveryDate: load.deliveryDate,
      amountCents: input.grossRateCents,
    },
    accessorialLines,
    factorAssignment: input.factorAssignment ?? null,
    totalCents: invoiceFaceValueCents(input.grossRateCents, projectedAccessorialCents),
  };
}
