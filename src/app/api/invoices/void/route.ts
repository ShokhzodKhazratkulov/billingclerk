import { NextRequest, NextResponse } from "next/server";
import { logActionCritical } from "@/lib/audit-critical";
import { clientIp } from "@/lib/client-ip";
import { captureError } from "@/lib/observe";
import { voidInvoiceTx } from "@/lib/invoice-void";
import { paymentCutoverResponse } from "@/lib/payments/payment-route-support";
import { requireRole } from "@/lib/require-role";
import { invoiceVoidSchema } from "@/lib/validation-invoice-actions";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";

export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;
  const body = parseOr400(invoiceVoidSchema, await request.json().catch(() => null));
  if (body instanceof NextResponse) return body;

  try {
    const result = await withOrg(org.orgId, async (tx) => {
      const reverted = await voidInvoiceTx(tx, org.orgId, {
        loadId: body.loadId,
        reason: body.reason,
        expectedInvoiceNumber: body.expectedInvoiceNumber,
        actor: { userId: org.userId, email: org.email },
      });
      if (reverted.kind !== "reverted") return reverted;

      await logActionCritical(org, {
        action: "invoice.void",
        entityType: "Load",
        entityId: reverted.loadId,
        changes: {
          reason: body.reason,
          reversedPaymentCount: reverted.reversedPaymentCount,
          before: {
            ...reverted.priorInvoice,
            invoiceStatus: reverted.priorStatus,
            invoiceNumber: reverted.priorInvoiceNumber,
          },
          after: { invoiceStatus: "Pending", invoiceNumber: null },
        },
        route: "/api/invoices/void",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx);

      return reverted;
    });

    if (result.kind === "not_found") {
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    }
    if (result.kind === "invalid_status") {
      return NextResponse.json({
        error: `Invoices with status ${result.priorStatus} cannot be reverted`,
      }, { status: 409 });
    }
    if (result.kind === "activity_present") {
      return NextResponse.json({ error: "This invoice has posted payments or adjustments. Void cannot undo them. Use a credit or write-off for the remaining debt, or explicitly reverse an erroneous posting first.", reason: "activity_present" }, { status: 409 });
    }
    if (result.kind === "conflict") {
      return NextResponse.json({
        error: "Invoice status changed while it was being reverted. Refresh and try again.",
      }, { status: 409 });
    }
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const cutover = paymentCutoverResponse(error);
    if (cutover) return cutover;
    captureError(error, { scope: "api.invoices.void.POST", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to revert invoice" }, { status: 500 });
  }
}
