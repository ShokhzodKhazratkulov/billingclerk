import { NextRequest, NextResponse } from "next/server";
import { readInvoiceEmailPreview } from "@/lib/invoice-email";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";
import { invoiceEmailPreviewQuerySchema } from "@/lib/validation-invoice-actions";
import { parseOr400 } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/invoices/email-preview?loadId= — the exact email a manual reminder
 * send would dispatch (recipient, subject, body, attachment name), so the
 * review dialog shows a human what they are approving BEFORE anything sends.
 * Read-only: renders no PDF, writes no claim/ledger rows. Same role gate as
 * POST /api/invoices/resend — the preview reveals broker email + amounts.
 * Blocked states return the SAME status codes/messages as the send preflight,
 * so the dialog surfaces the real reason instead of a generic failure.
 */
export async function GET(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;
  const query = parseOr400(
    invoiceEmailPreviewQuerySchema,
    { loadId: new URL(request.url).searchParams.get("loadId") ?? "" }
  );
  if (query instanceof NextResponse) return query;

  try {
    const preview = await readInvoiceEmailPreview(org.orgId, query.loadId);
    switch (preview.status) {
      case "not_found":
        return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
      case "not_billed":
        return NextResponse.json({ error: "This load has not been invoiced yet." }, { status: 409 });
      case "unverified_email":
        return NextResponse.json({
          error: "Confirm this broker email in the Contact Book before sending an invoice.",
        }, { status: 422 });
      case "no_email":
        return NextResponse.json({
          error: "Add a broker email in the Contact Book before sending an invoice.",
        }, { status: 422 });
      case "opted_out":
        return NextResponse.json({
          error: "Invoice email is turned off for this organization (Settings → Automations).",
        }, { status: 422 });
      case "ok":
        return NextResponse.json({
          to: preview.to,
          subject: preview.subject,
          body: preview.body,
          html: preview.html,
          invoiceNumber: preview.invoiceNumber,
          attachmentName: preview.attachmentName,
        });
    }
  } catch (error) {
    captureError(error, { scope: "api.invoices.email-preview.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to build the email preview" }, { status: 500 });
  }
}
