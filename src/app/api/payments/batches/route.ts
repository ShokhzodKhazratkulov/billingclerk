import { NextRequest, NextResponse } from "next/server";
import { logActionCritical } from "@/lib/audit-critical";
import { clientIp } from "@/lib/client-ip";
import { createRemittanceBatchTx } from "@/lib/payments/remittance-batch";
import {
  remittanceBatchCreateBodySchema,
  requiredDateDay,
  requiredPositiveCents,
} from "@/lib/payments/payment-route-input";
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
    const body = parseOr400(remittanceBatchCreateBodySchema, await request.json().catch(() => null));
    if (body instanceof NextResponse) return body;
    const result = await withOrg(org.orgId, async (tx) => {
      const created = await createRemittanceBatchTx(tx, org.orgId, {
        requestId: body.requestId,
        customerId: body.customerId,
        payerLabel: body.payerLabel,
        batchReference: body.batchReference,
        receivedDate: requiredDateDay(body.receivedDate, "receivedDate"),
        statedTotalCents: requiredPositiveCents(body.statedTotal, "statedTotal"),
        method: body.method,
        sourceDocumentId: body.sourceDocumentId,
      });
      if (!created.deduplicated) await logActionCritical(org, {
        action: "payment.batch.create",
        entityType: "RemittanceBatch",
        entityId: created.batch.id,
        route: "POST /api/payments/batches",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
        changes: {
          statedTotalCents: created.batch.statedTotalCents,
          method: created.batch.method,
          receivedDate: created.batch.receivedDate,
        },
      }, tx);
      return created;
    });
    return NextResponse.json(
      { batch: result.batch, deduplicated: result.deduplicated },
      { status: result.deduplicated ? 200 : 201 },
    );
  } catch (error) {
    return paymentRouteError(error, "api.payments.batches.POST");
  }
}
