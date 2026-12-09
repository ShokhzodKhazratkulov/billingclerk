/**
 * Web invoice generation (P-B). Until now createInvoice() was reachable ONLY from
 * the Telegram bot (/invoice command, bot.ts/intents.ts) — a web user could flip
 * an invoiceStatus label in the billing view but could never allocate a real
 * INV-YYYYMM-NNNN number, set a terms-based due date, or trigger the QBO push.
 * This exposes the SAME createInvoice() to the web so both surfaces produce
 * identical, idempotent invoices.
 *
 * POST /api/invoices  { loadId }  → generate (or return the existing) invoice.
 *
 * Role-gated to billing roles (admin/accountant; owner bypasses in requireRole).
 * createInvoice runs its own withOrg(orgId) tx and is idempotent — a second call
 * for an already-invoiced load returns the same number, never a duplicate.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { createInvoice } from "@/lib/invoice";
import { createInvoiceBatch, INVOICE_BATCH_CAP } from "@/lib/invoice-batch";
import { z } from "zod";

const invoiceCreateSchema = z.object({
  loadId: z.string().min(1, "loadId is required"),
});
const invoiceBatchSchema = z.object({
  loadIds: z.array(z.string().min(1)).min(1).max(INVOICE_BATCH_CAP),
});

export async function POST(request: NextRequest) {
  // Generating an invoice is a billing action — admin/accountant (owner bypasses).
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;

  // Guard the parse: an empty/non-JSON body would otherwise throw a bare 500.
  // Null → parseOr400 returns a clean 400 (loadId required) instead.
  const body = await request.json().catch(() => null);
  if (body && typeof body === "object" && "loadIds" in body) {
    const batch = parseOr400(invoiceBatchSchema, body);
    if (batch instanceof NextResponse) return batch;
    return NextResponse.json(await createInvoiceBatch(batch.loadIds, org.orgId, org));
  }
  const parsed = parseOr400(invoiceCreateSchema, body);
  if (parsed instanceof NextResponse) return parsed;

  // createInvoice scopes by orgId internally (its withOrg tx) and refuses to
  // cross tenants, so passing the caller's orgId is the whole authorization.
  // Pass the human OrgSession so the P1 audit-trail attributes the allocation
  // to the real web user, not a generic system actor.
  const result = await createInvoice(parsed.loadId, org.orgId, org);
  if (!result.ok) {
    if (result.reason === "missing_invoice_docs") {
      return NextResponse.json(
        {
          error: result.message,
          code: result.reason,
          missingDocs: result.missingDocs ?? [],
        },
        { status: 409 }
      );
    }
    // Not-found / ambiguous / no-financials are caller errors, not server faults.
    return NextResponse.json({ error: result.message }, { status: 400 });
  }
  return NextResponse.json({
    success: true,
    created: result.created ?? false, // false = the load was already invoiced
    invoiceNumber: result.invoiceNumber,
    message: result.message,
  });
}
