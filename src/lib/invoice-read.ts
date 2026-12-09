/**
 * Shared org-scoped invoice read (Phase 1a delivery gap). The web document route
 * (/api/invoices/document) and the auto-email path (invoice-email.ts) both need
 * the SAME assembled InvoiceVM for one load — so the DB read + billed guard +
 * buildInvoiceViewModel live here ONCE, and both callers import it. (Thin routes,
 * logic in lib: the route was doing this read inline; it's lifted here so the two
 * surfaces can never drift on what "the invoice for this load" is.)
 *
 * SERVER-ONLY: pulls in db/with-org (RLS). A client bundle must never import it
 * (defect class C-8) — invoice-document.ts stays the client-safe VM/type module.
 * Financials is RLS-governed → its read runs inside withOrg(orgId). The org
 * (branding) is BOOTSTRAP_EXEMPT (keyed by its own id), so it's a plain read.
 */
import "server-only";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { buildInvoiceViewModel, type InvoiceVM } from "@/lib/invoice-document";
import { toDayStringUTC } from "@/lib/date-utils";
import { isBilled } from "@/lib/invoice-status";
import { approvedInvoiceAccessorials } from "@/lib/revenue/accessorials";
import { readFactorStampDataUri } from "@/lib/factoring/stamp";

/** Discriminated result so callers distinguish "no such invoice for this load"
 *  (404 / skip) from "load exists but isn't billed yet" (404 / skip) from a VM. */
export type InvoiceReadResult =
  | { status: "ok"; vm: InvoiceVM; invoiceNumber: string | null; recipientEmail: string | null; recipientSource: string | null }
  | { status: "not_found" }
  | { status: "not_billed" };

function dayOrNull(d: Date | null | undefined): string | null {
  return d ? toDayStringUTC(d) : null;
}

/**
 * Read + assemble the invoice VM for one load within an org. Returns the VM plus
 * the bill-to email AND its provenance (recipientSource) so the auto-email gate
 * can enforce the "OCR-seeded (parsed) emails are never auto-recipients" rule —
 * the web route ignores those extra fields and just renders vm.
 */
export async function readInvoiceForLoad(orgId: string, loadId: string): Promise<InvoiceReadResult> {
  // Financials is RLS-governed → read inside withOrg. The load + its customer
  // ride the include; loadId is unique on Financials, and the orgId filter keeps
  // it tenant-scoped on top of RLS.
  const read = await withOrg(orgId, async (tx) => {
    const fin = await tx.financials.findFirst({
      where: { loadId, orgId },
      include: {
        assignedFactor: true,
        load: {
          include: {
            customer: true,
            order: {
              include: {
                vehicles: { where: { voidedAt: null }, orderBy: { position: "asc" } },
              },
            },
          },
        },
      },
    });
    if (!fin) return null;
    const accessorialLines = await approvedInvoiceAccessorials(tx, orgId, fin.loadId);
    return { fin, accessorialLines };
  });
  const fin = read?.fin ?? null;
  if (!fin) return { status: "not_found" };

  // Only serve/send a document for a genuinely BILLED load. A Financials row
  // exists (Pending, invoiceNumber null) the moment a load carries a gross rate —
  // long before it's billed. The "billed" predicate is the shared isBilled()
  // authority so this can never drift from billing-view / the web route.
  if (!isBilled(fin.invoiceNumber, fin.invoiceStatus)) return { status: "not_billed" };

  // ACC-5 load-bearing control: the assignment comes from the tenant-scoped
  // Financials row above. No client payload can name or override a factor or
  // storage key. Resolve bounded image CONTENT outside the RLS transaction;
  // a missing/broken image still leaves the mandatory text NOA below.
  const assignedFactor = fin.assignedFactor;
  const noaStampDataUri = assignedFactor
    ? await readFactorStampDataUri(orgId, assignedFactor.noaStampFileKey)
    : null;

  // Org branding header (bootstrap-exempt: keyed by its own id, no orgId column).
  const orgRow = await prisma.organization.findUnique({
    where: { id: orgId },
    select: {
      name: true, address: true, phone: true, usDot: true, mcNumber: true, remitTo: true, logoKey: true,
    },
  });

  const load = fin.load;
  const customer = load.customer;
  const orderId = load.order?.externalOrderId ?? load.loadNumber;
  const vehicleSummary = load.order?.vehicles
    .map((vehicle) => [vehicle.vehicleInfo, vehicle.rawVin].filter(Boolean).join(" · "))
    .filter(Boolean)
    .join("; ") || load.vehicleInfo;

  const vm = buildInvoiceViewModel({
    company: {
      name: orgRow?.name ?? "—",
      address: orgRow?.address ?? null,
      phone: orgRow?.phone ?? null,
      usDot: orgRow?.usDot ?? null,
      mcNumber: orgRow?.mcNumber ?? null,
      remitTo: orgRow?.remitTo ?? null,
      hasLogo: Boolean(orgRow?.logoKey),
      // Opaque cache-buster (last 12 chars — the random+name part, NOT a usable
      // pointer) so a replaced logo isn't served stale; absent when there's no logo.
      logoVersion: orgRow?.logoKey ? orgRow.logoKey.slice(-12) : null,
    },
    billTo: {
      // customerName is the denormalized display cache on the load; the Customer
      // relation (when linked) carries address/email.
      name: customer?.name ?? load.customerName,
      address: customer?.address ?? null,
      email: customer?.email ?? null,
    },
    // On reconciled/imported billed loads invoiceNumber + invoicedAt can be NULL
    // (billed by status, never web-invoiced). Show the load number as a stand-in
    // reference, and date from invoicedAt else the load's createdAt.
    invoiceNumber: fin.invoiceNumber ?? (orderId ? `Order ${orderId}` : "—"),
    invoiceDate: dayOrNull(fin.invoicedAt ?? load.createdAt),
    dueDate: dayOrNull(fin.dueDate),
    status: fin.invoiceStatus,
    load: {
      origin: load.origin,
      destination: load.destination,
      loadNumber: orderId,
      vehicleInfo: vehicleSummary,
      pickupDate: dayOrNull(load.pickupDate),
      deliveryDate: dayOrNull(load.deliveryDate),
    },
    grossRateCents: fin.grossRate,
    invoiceAccessorialCents: fin.invoiceAccessorialCents,
    accessorialLines: read?.accessorialLines ?? [],
    factorAssignment: assignedFactor
      ? {
          name: assignedFactor.name,
          remitToAddress: assignedFactor.remitToAddress,
          contactEmail: assignedFactor.contactEmail,
          contactPhone: assignedFactor.contactPhone,
          noaStampDataUri,
        }
      : null,
  });

  return {
    status: "ok",
    vm,
    invoiceNumber: fin.invoiceNumber,
    // The auto-email gate reads BOTH: the raw email AND its provenance. The web
    // route ignores these and renders vm only.
    recipientEmail: customer?.email ?? null,
    recipientSource: customer?.emailSource ?? null,
  };
}
