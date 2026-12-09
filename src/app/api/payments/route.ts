import { NextRequest, NextResponse } from "next/server";
import { logActionCritical } from "@/lib/audit-critical";
import { clientIp } from "@/lib/client-ip";
import { parseOr400 } from "@/lib/validation";
import { postPayment } from "@/lib/payments/post-payment";
import { readInvoicePaymentsTx } from "@/lib/payments/payment-read";
import {
  optionalFeeCents,
  paymentListQuerySchema,
  paymentPostBodySchema,
  requiredDateDay,
  requiredPositiveCents,
} from "@/lib/payments/payment-route-input";
import { PAYMENT_ROLES, paymentRouteError } from "@/lib/payments/payment-route-support";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const org = await requireRole([...PAYMENT_ROLES]);
  if (org instanceof NextResponse) return org;
  try {
    const query = parseOr400(
      paymentListQuerySchema,
      Object.fromEntries(new URL(request.url).searchParams),
    );
    if (query instanceof NextResponse) return query;
    return NextResponse.json(
      await withOrg(org.orgId, (tx) => readInvoicePaymentsTx(tx, org.orgId, query.financialsId)),
    );
  } catch (error) {
    return paymentRouteError(error, "api.payments.GET");
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole([...PAYMENT_ROLES]);
  if (org instanceof NextResponse) return org;
  try {
    const body = parseOr400(paymentPostBodySchema, await request.json().catch(() => null));
    if (body instanceof NextResponse) return body;
    const amountCents = requiredPositiveCents(body.amount, "amount");
    const result = await withOrg(org.orgId, async (tx) => {
      const posted = await postPayment(tx, org.orgId, {
        requestId: body.requestId,
        financialsId: body.financialsId,
        amountCents,
        feeCents: optionalFeeCents(body.fee),
        direction: body.direction,
        method: body.method,
        referenceNumber: body.referenceNumber,
        receivedDate: requiredDateDay(body.receivedDate, "receivedDate"),
        shortPayReasonCode: body.shortPayReasonCode,
        shortPayNotes: body.shortPayNotes,
        actorKind: "user",
        postedByUserId: org.userId,
        postedByEmail: org.email,
        remittanceBatchId: body.remittanceBatchId,
        paymentEvidenceId: body.paymentEvidenceId,
        claimId: body.claimId,
      });
      if (!posted.deduplicated) {
        await logActionCritical(org, {
          action: "payment.post",
          entityType: "InvoicePayment",
          entityId: posted.payment.id,
          route: "POST /api/payments",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
          changes: {
            financialsId: body.financialsId,
            amountCents,
            direction: body.direction,
            method: body.method,
          },
        }, tx);
      }
      return posted;
    });
    return NextResponse.json(result, { status: result.deduplicated ? 200 : 201 });
  } catch (error) {
    return paymentRouteError(error, "api.payments.POST");
  }
}
