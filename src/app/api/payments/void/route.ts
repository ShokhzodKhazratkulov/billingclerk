import { NextRequest, NextResponse } from "next/server";
import { logActionCritical } from "@/lib/audit-critical";
import { clientIp } from "@/lib/client-ip";
import { PostPaymentError } from "@/lib/payments/payment-errors";
import { postReversal } from "@/lib/payments/post-payment";
import { paymentVoidBodySchema } from "@/lib/payments/payment-route-input";
import { PAYMENT_ROLES, paymentRouteError } from "@/lib/payments/payment-route-support";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const org = await requireRole([...PAYMENT_ROLES]);
  if (org instanceof NextResponse) return org;
  try {
    const body = parseOr400(paymentVoidBodySchema, await request.json().catch(() => null));
    if (body instanceof NextResponse) return body;
    const result = await withOrg(org.orgId, async (tx) => {
      const target = await tx.invoicePayment.findFirst({
        where: { id: body.paymentId, orgId: org.orgId, financialsId: body.financialsId },
        select: { method: true },
      });
      if (!target) {
        throw new PostPaymentError("reversal_target_not_found", "Payment to reverse was not found");
      }
      const reversed = await postReversal(tx, org.orgId, {
        financialsId: body.financialsId,
        reversesPaymentId: body.paymentId,
        voidReason: body.reason,
        method: target.method,
        actorKind: "user",
        postedByUserId: org.userId,
        postedByEmail: org.email,
      });
      if (!reversed.deduplicated) {
        await logActionCritical(org, {
          action: "payment.reverse",
          entityType: "InvoicePayment",
          entityId: reversed.reversal.id,
          route: "POST /api/payments/void",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
          changes: { paymentId: body.paymentId, reason: body.reason },
        }, tx);
      }
      return reversed;
    });
    return NextResponse.json(result, { status: result.deduplicated ? 200 : 201 });
  } catch (error) {
    return paymentRouteError(error, "api.payments.void.POST");
  }
}
