import { NextRequest, NextResponse } from "next/server";
import { sendInvoiceEmailWithIdentity } from "@/lib/invoice-email";
import { readInvoiceForLoad } from "@/lib/invoice-read";
import {
  claimInvoiceResend,
  readInvoiceDeliveryIndex,
  recordInvoiceDeliverySuccess,
  releaseInvoiceResendClaim,
} from "@/lib/invoice-resend";
import { captureError } from "@/lib/observe";
import { requireOrgSession } from "@/lib/require-auth";
import { requireRole } from "@/lib/require-role";
import { invoiceResendSchema } from "@/lib/validation-invoice-actions";
import { parseOr400 } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  try {
    return NextResponse.json(await readInvoiceDeliveryIndex(org.orgId));
  } catch (error) {
    captureError(error, { scope: "api.invoices.resend.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to fetch invoice delivery history" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;
  const body = parseOr400(invoiceResendSchema, await request.json().catch(() => null));
  if (body instanceof NextResponse) return body;

  try {
    // Actionable preflight happens before the idempotency claim. The email
    // helper re-reads and re-enforces provenance immediately before transport.
    const read = await readInvoiceForLoad(org.orgId, body.loadId);
    if (read.status === "not_found") {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }
    if (read.status === "not_billed") {
      return NextResponse.json({ error: "This load has not been invoiced yet." }, { status: 409 });
    }
    if (read.recipientSource === "parsed") {
      return NextResponse.json({
        error: "Confirm this broker email in the Contact Book before sending an invoice.",
      }, { status: 422 });
    }
    if (!read.recipientEmail?.trim()) {
      return NextResponse.json({
        error: "Add a broker email in the Contact Book before sending an invoice.",
      }, { status: 422 });
    }

    const claimed = await claimInvoiceResend(org.orgId, body.loadId, org.userId, body.requestId);
    if (!claimed) {
      return NextResponse.json({ sent: false, duplicate: true }, { status: 202 });
    }
    const delivery = await sendInvoiceEmailWithIdentity(org.orgId, body.loadId);
    if (!delivery.sent) {
      if (!delivery.attempted) {
        // Definitive preflight failure — transport never ran, so releasing the
        // claim keeps this requestId honest for a true retry. An AMBIGUOUS
        // failure (attempted=true) stays claimed: the provider may have
        // delivered, and a replayed send could double-bill the broker.
        await releaseInvoiceResendClaim(org.orgId, body.loadId, org.userId, body.requestId);
      }
      return NextResponse.json({
        error: "Invoice email was not sent. Confirm the broker email and mail delivery settings.",
      }, { status: 422 });
    }
    await recordInvoiceDeliverySuccess(
      org.orgId,
      body.loadId,
      delivery.invoiceNumber,
      body.requestId,
      org
    );
    return NextResponse.json({ sent: true });
  } catch (error) {
    captureError(error, { scope: "api.invoices.resend.POST", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to resend invoice" }, { status: 500 });
  }
}
