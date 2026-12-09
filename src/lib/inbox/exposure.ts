/**
 * EXPOSURE PRICING — docs/INBOX_CONTRACT.md §4 (owner ruling D6, FROZEN).
 *
 * SERVER-ONLY (C-8): this module reaches `Prisma.TransactionClient`. The
 * vocabulary a client component needs (`ExposureBasis`, the band constants)
 * lives in the zero-server-import modules `./contract.ts` and `./list-types.ts`.
 *
 * ------------------------------------------------------------------------
 * THE PRECEDENCE ORDER, and why it is this order
 * ------------------------------------------------------------------------
 *   1. EVIDENCE amount (`PaymentEvidence.amountCents`)  → basis "evidence"
 *   2. INVOICE open balance (`grossRate − paidAmountCents`) → basis "invoice"
 *   3. INVOICE face value (`grossRate`, paid amount UNKNOWN) → basis "estimate"
 *   4. nothing derivable → `cents: null`, basis "none"
 *
 * (1) leads because a recon card's subject IS a payment that arrived: the money
 * at risk is the amount the payer's document named, not whatever invoice we may
 * later match it to. Pricing an unmatched $4,200 remittance by a $500 invoice
 * guess would understate the decision by 8x.
 *
 * (2) is the contract's literal definition of exposure. It requires a MEASURED
 * `paidAmountCents`; the column is nullable and NULL means UNKNOWN, never 0
 * (schema.prisma, C-5), so a NULL there may not be coerced into the subtraction.
 *
 * (3) is the honest fallback for the overwhelmingly common case: an invoice that
 * has never been paid carries `paidAmountCents = NULL`, and its exposure is its
 * whole face value. The basis is recorded as "estimate" — NOT "invoice" — so a
 * later reader can tell "we subtracted a measured payment" apart from "we
 * assumed nothing had been received". That distinction is exactly what
 * `exposureBasis` exists to preserve (§4: stored per item "so a later change to
 * what exposure MEANS is auditable rather than retroactive").
 *
 * (4) IS THE POINT OF THE WHOLE COLUMN BEING NULLABLE. `NULL` = "no exposure is
 * derivable" — a FINDING to surface with its own band and count, never `0`
 * (C-5). 71 of today's 87 legacy items would land here; writing 0 would rank
 * every one of them as harmless at the bottom of a DESC money sort.
 *
 * ------------------------------------------------------------------------
 * A DUNNING DRAFT IS PRICED BY *ITS* INVOICE
 * ------------------------------------------------------------------------
 * §4, verbatim: "never by the customer's whole AR balance — otherwise one
 * customer dominates the top of the list and the queue stops being a work
 * order." This module enforces that structurally: it resolves at most ONE
 * `Financials` row per item (via `financialsId`, else via the item's `loadId`,
 * which is 1:1 with `Financials`) and NEVER aggregates by `customerId`. There is
 * no code path here that can sum a customer's invoices.
 *
 * ------------------------------------------------------------------------
 * BATCHED, NOT PER-ITEM
 * ------------------------------------------------------------------------
 * `deriveExposures` takes the whole batch and issues at most three queries for
 * it. `deriveExposure` is the one-item wrapper. The repricer walks thousands of
 * rows; a per-item resolve would be an N+1 inside a 15s transaction ceiling
 * (`with-org.ts`).
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import { invoiceFaceValueCents } from "@/lib/money";
import { invoiceArBalanceCents } from "@/lib/payments/payment-view";
import { EXPOSURE_BAND_PRICED, EXPOSURE_BAND_UNPRICED } from "./contract";
import { EXPOSURE_BASES, type ExposureBasis } from "./list-types";

export { EXPOSURE_BASES };
export type { ExposureBasis };

/** A priced or deliberately-unpriced exposure, with the basis that produced it. */
export interface Exposure {
  /** Integer cents, or NULL = "no exposure is derivable". NEVER 0 for unknown. */
  cents: number | null;
  basis: ExposureBasis;
}

/** The single unpriced answer, so every "we could not price this" is identical. */
export const UNPRICED_EXPOSURE: Exposure = { cents: null, basis: "none" };

/**
 * The materialised sort band for an exposure. The database CHECK
 * `("exposureCents" IS NULL) = ("exposureBand" = 1)` is the enforcement; this
 * helper exists so no writer ever has to remember which way round it goes.
 */
export function exposureBandFor(cents: number | null): number {
  return cents === null ? EXPOSURE_BAND_UNPRICED : EXPOSURE_BAND_PRICED;
}

/** The columns of an InboxItem that pricing reads. Nothing else is consulted. */
export interface ExposureSubject {
  id: string;
  evidenceId: string | null;
  financialsId: string | null;
  loadId: string | null;
}

interface InvoiceFacts {
  grossRate: number;
  invoiceAccessorialCents?: number;
  paidAmountCents: number | null;
  writeOffCents: number | null;
}

/**
 * Price ONE resolved invoice. Split out so the two ways of REACHING an invoice
 * (`financialsId`, or the item's `loadId`) can never price it differently —
 * C-17: the fix must land where every caller consumes it, not in one branch.
 */
export function priceInvoice(invoice: InvoiceFacts): Exposure {
  const accessorialCents = invoice.invoiceAccessorialCents ?? 0;
  if (!Number.isInteger(invoice.grossRate) || !Number.isInteger(accessorialCents)) return UNPRICED_EXPOSURE;
  // Either measured cache makes the canonical open balance authoritative.
  if (invoice.paidAmountCents !== null || invoice.writeOffCents !== null) {
    return {
      cents: invoiceArBalanceCents(
        invoice.grossRate,
        invoice.paidAmountCents,
        invoice.writeOffCents,
        accessorialCents,
      ),
      basis: "invoice",
    };
  }
  // paidAmountCents IS NULL = we do not know what was received. The face value
  // is the honest upper bound, and the basis records that we assumed nothing.
  return {
    cents: invoiceFaceValueCents(invoice.grossRate, accessorialCents),
    basis: "estimate",
  };
}

/**
 * Price a batch of items. Returns a Map keyed by item id; an item with no
 * derivable exposure is present in the map with `UNPRICED_EXPOSURE`, never
 * absent — a missing key and a null price must not be the same thing to a
 * caller that then writes a band.
 *
 * TENANT SCOPE IS EXPLICIT ON EVERY QUERY (`orgId`) even though `tx` is already
 * GUC-scoped by `withOrg`: the app-layer filter is defence in depth and RLS is
 * the floor beneath it (with-org.ts's own rule), never a substitute.
 */
export async function deriveExposures(
  tx: Prisma.TransactionClient,
  orgId: string,
  subjects: readonly ExposureSubject[]
): Promise<Map<string, Exposure>> {
  const out = new Map<string, Exposure>();
  if (subjects.length === 0) return out;

  const evidenceIds = [...new Set(subjects.map((s) => s.evidenceId).filter(isId))];
  const financialsIds = [...new Set(subjects.map((s) => s.financialsId).filter(isId))];
  // Only items that do NOT already name an invoice need the load→invoice hop.
  const loadIds = [
    ...new Set(
      subjects.filter((s) => s.financialsId === null).map((s) => s.loadId).filter(isId)
    ),
  ];

  const [evidenceRows, invoiceRows, invoiceByLoadRows] = await Promise.all([
    evidenceIds.length === 0
      ? []
      : tx.paymentEvidence.findMany({
          where: { orgId, id: { in: evidenceIds } },
          select: { id: true, amountCents: true },
        }),
    financialsIds.length === 0
      ? []
      : tx.financials.findMany({
          where: { orgId, id: { in: financialsIds } },
          select: { id: true, grossRate: true, invoiceAccessorialCents: true, paidAmountCents: true, writeOffCents: true },
        }),
    loadIds.length === 0
      ? []
      : tx.financials.findMany({
          where: { orgId, loadId: { in: loadIds } },
          select: { loadId: true, grossRate: true, invoiceAccessorialCents: true, paidAmountCents: true, writeOffCents: true },
        }),
  ]);

  const evidenceById = new Map(evidenceRows.map((r) => [r.id, r.amountCents]));
  const invoiceById = new Map(invoiceRows.map((r) => [r.id, r as InvoiceFacts]));
  const invoiceByLoadId = new Map(invoiceByLoadRows.map((r) => [r.loadId, r as InvoiceFacts]));

  for (const subject of subjects) {
    out.set(subject.id, priceSubject(subject, evidenceById, invoiceById, invoiceByLoadId));
  }
  return out;
}

function priceSubject(
  subject: ExposureSubject,
  evidenceById: ReadonlyMap<string, number | null>,
  invoiceById: ReadonlyMap<string, InvoiceFacts>,
  invoiceByLoadId: ReadonlyMap<string, InvoiceFacts>
): Exposure {
  // 1. The evidence amount, when the payer's document named one. `amountCents`
  //    is itself nullable and NULL there also means UNKNOWN (schema.prisma:
  //    "NEVER 0 (C-5): a 0 would read as 'paid literally nothing'"), so a
  //    null-amount evidence row falls THROUGH to the invoice rules rather than
  //    pricing the card at zero.
  if (subject.evidenceId !== null) {
    const amount = evidenceById.get(subject.evidenceId);
    if (amount !== undefined && amount !== null) return { cents: amount, basis: "evidence" };
  }

  // 2/3. AT MOST ONE invoice, resolved by id first and by the item's own load
  //      second. Never a customer-wide aggregate (§4).
  if (subject.financialsId !== null) {
    const invoice = invoiceById.get(subject.financialsId);
    if (invoice !== undefined) return priceInvoice(invoice);
  }
  if (subject.financialsId === null && subject.loadId !== null) {
    const invoice = invoiceByLoadId.get(subject.loadId);
    if (invoice !== undefined) return priceInvoice(invoice);
  }

  // 4. Nothing derivable. A finding, not a zero.
  return UNPRICED_EXPOSURE;
}

/** One item's exposure. Thin wrapper over the batch so there is ONE algorithm. */
export async function deriveExposure(
  tx: Prisma.TransactionClient,
  orgId: string,
  subject: ExposureSubject
): Promise<Exposure> {
  const priced = await deriveExposures(tx, orgId, [subject]);
  return priced.get(subject.id) ?? UNPRICED_EXPOSURE;
}

function isId(value: string | null): value is string {
  return value !== null && value.length > 0;
}
