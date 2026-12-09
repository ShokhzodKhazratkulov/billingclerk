/**
 * GET /api/invoices/document?loadId=<loadId> — the assembled invoice VM for the
 * printable invoice document (Phase 7 #5). Keyed on loadId (what the billing
 * view holds; Financials is 1:1 with Load via loadId @unique).
 *
 * Org-scoped read inside withOrg (Financials is RLS-governed). Joins the load
 * (line detail), the org (company header / branding from Phase 7 #4), and the
 * customer (bill-to). Money stays integer cents; dates become "YYYY-MM-DD".
 *
 * Any member may read it (requireOrgSession) — same posture as the settlement
 * statement route; it's a business document, not secrets.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { readInvoiceForLoad } from "@/lib/invoice-read";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;

  const loadId = new URL(request.url).searchParams.get("loadId");
  if (!loadId) return NextResponse.json({ error: "loadId required" }, { status: 400 });

  try {
    // ONE shared org-scoped read (readInvoiceForLoad, src/lib/invoice-read.ts) —
    // the SAME read the auto-email path uses, so the printable document and the
    // emailed PDF can never drift. It runs the withOrg(Financials) read + the
    // billed guard (isBilled — the shared authority: on reconciled prod data MANY
    // billed loads carry a status but a NULL invoiceNumber, so an invoiceNumber-
    // only guard would 404 every real invoice) + buildInvoiceViewModel. Without
    // the billed guard, direct-navigating to /invoices/<pendingLoadId> (a
    // guessable URL) would render a full "INVOICE" for a never-invoiced load — an
    // AR-integrity hazard.
    const result = await readInvoiceForLoad(org.orgId, loadId);
    if (result.status === "not_found") {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }
    if (result.status === "not_billed") {
      return NextResponse.json(
        { error: "This load hasn't been invoiced yet." },
        { status: 404 }
      );
    }
    return NextResponse.json(result.vm);
  } catch (error) {
    captureError(error, { scope: "api.invoices.document.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to load invoice" }, { status: 500 });
  }
}
